#!/usr/bin/env python3
"""Rare-disease D1 lead pipeline: sync + verify, local vector DB, graph flags.

Literature-mined research hypotheses only. Not clinical proof or medical advice.
Stdlib only. Reads the public API; needs no key.

  python3 tools/rare_disease/pipeline.py sync     # fetch leads, download raw PMC OA bytes, hash, verify quotes
  python3 tools/rare_disease/pipeline.py build    # build data/rare_disease.sqlite (vector store)
  python3 tools/rare_disease/pipeline.py search "tremor clonazepam" [-k 5]
  python3 tools/rare_disease/pipeline.py graph    # multi-disease drugs and contradictory outcomes
  python3 tools/rare_disease/pipeline.py graph-ids  # same, grouped by RxNorm/MONDO ids (run normalize.py first)
"""
import argparse, collections, hashlib, json, math, os, re, sqlite3, struct, sys, urllib.request

API = "https://bounty.brelsfordsoftware.com/v1/queues/rare-disease/leads?limit=1000"
S3 = "https://pmc-oa-opendata.s3.amazonaws.com/{p}.1/{p}.1.txt"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DATA = os.path.join(ROOT, "data")
CACHE = os.path.join(DATA, "pmc_cache")  # raw bytes, gitignored
VERIFIED = os.path.join(DATA, "d1_leads_verified.json")
DB = os.path.join(DATA, "rare_disease.sqlite")
DIM = 512


def get(url):
    return urllib.request.urlopen(url, timeout=60).read()


def norm(s):
    for a, b in {"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-",
                 "\u2014": "-", "\u2010": "-", "\u2011": "-", "\xa0": " "}.items():
        s = s.replace(a, b)
    return re.sub(r"\s+", " ", re.sub(r"-\s*\n\s*", "-", s)).lower()


def sync():
    os.makedirs(CACHE, exist_ok=True)
    leads = json.loads(get(API))["leads"]
    for l in leads:
        f = os.path.join(CACHE, l["pmcid"] + ".txt")
        if not os.path.exists(f):
            open(f, "wb").write(get(S3.format(p=l["pmcid"])))
        raw = open(f, "rb").read()
        text = raw.decode("utf-8")
        l["paper_sha256_computed"] = hashlib.sha256(raw).hexdigest()
        l["hash_matches_published"] = (None if not l["paper_sha256"]
                                       else l["paper_sha256"] == l["paper_sha256_computed"])
        l["quote_exact"] = l["quote"] in text  # raw bytes, NBSP preserved
        l["quote_normalized"] = norm(l["quote"]) in norm(text)
    json.dump({"note": "literature-mined research hypotheses, not medical advice", "leads": leads},
              open(VERIFIED, "w"), indent=1, ensure_ascii=False)
    n = len(leads)
    print(f"{n} leads | exact quotes {sum(l['quote_exact'] for l in leads)} | "
          f"normalized-only {sum(l['quote_normalized'] and not l['quote_exact'] for l in leads)} | "
          f"unmatched {sum(not l['quote_normalized'] for l in leads)} | "
          f"hash mismatches {sum(l['hash_matches_published'] is False for l in leads)}")


def embed(text):
    """Hashed char 3-5gram vector, L2-normalised. Offline, deterministic, no model download."""
    v = [0.0] * DIM
    t = " " + re.sub(r"[^a-z0-9]+", " ", text.lower()) + " "
    for n in (3, 4, 5):
        for i in range(len(t) - n + 1):
            h = int.from_bytes(hashlib.md5(t[i:i + n].encode()).digest()[:4], "little")
            v[h % DIM] += 1.0 if (h >> 31) & 1 else -1.0
    m = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / m for x in v]


def pack(v): return struct.pack(f"{DIM}f", *v)
def unpack(b): return struct.unpack(f"{DIM}f", b)


def build():
    leads = json.load(open(VERIFIED))["leads"]
    if os.path.exists(DB): os.remove(DB)
    c = sqlite3.connect(DB)
    c.execute("""CREATE TABLE leads(id TEXT PRIMARY KEY, pmcid, drug, disease, effect, quote,
                 paper_sha256, quote_exact INT, status, vec BLOB)""")
    for l in leads:
        doc = f"{l['drug']} | {l['disease']} | {l['effect']} | {l['quote']}"
        c.execute("INSERT INTO leads VALUES(?,?,?,?,?,?,?,?,?,?)",
                  (l["id"], l["pmcid"], l["drug"], l["disease"], l["effect"], l["quote"],
                   l["paper_sha256_computed"], int(l["quote_exact"]), l["status"], pack(embed(doc))))
    c.commit()
    print(f"built {DB} with {len(leads)} rows")


def search(q, k):
    qv = embed(q)
    rows = sqlite3.connect(DB).execute(
        "SELECT id,pmcid,drug,disease,effect,quote,vec FROM leads").fetchall()
    sc = sorted(((sum(a * b for a, b in zip(qv, unpack(r[6]))), r) for r in rows), reverse=True)[:k]
    for s, r in sc:
        print(f"{s:.3f} {r[1]} [{r[4]}] {r[2]} / {r[3]}\n      \"{r[5][:160]}\"")


def graph():
    leads = json.load(open(VERIFIED))["leads"]
    by = collections.defaultdict(list)
    for l in leads:
        by[re.sub(r"\s+", " ", l["drug"].lower().replace("/", " "))].append(l)
    print("== drugs improved in 2+ distinct diseases (check regimen/standard-care before calling it repurposing)")
    for d, ls in sorted(by.items()):
        ds = {x["disease"].lower() for x in ls if x["effect"] == "improved"}
        if len(ds) > 1: print(f"  {d}: {sorted(ds)}")
    print("== contradictory outcomes (improved vs no_change/worse)")
    for d, ls in sorted(by.items()):
        eff = {x["effect"] for x in ls}
        if "improved" in eff and eff & {"no_change", "worse"}:
            print(f"  {d}: " + "; ".join(sorted({f"{x['disease']}={x['effect']}" for x in ls})))


def graph_ids():
    """Same flags as `graph`, grouped by RxNorm ingredient and MONDO id from normalize.py."""
    rows = [json.loads(x) for x in open(os.path.join(DATA, "d1_leads_normalized.jsonl"))]
    by = collections.defaultdict(list)
    for r in rows:
        if r["rxcui"]: by[(r["rxcui"], r["rxnorm_name"])].append(r)
    dis = lambda r: r["mondo_label"] if r["mondo_id"] and not r["mondo_note"] else r["disease_raw"].lower()
    print("== RxNorm ingredient improved in 2+ distinct diseases (MONDO label when the match is clean)")
    for (cui, name), rs in sorted(by.items(), key=lambda x: x[0][1] or ""):
        ds = {dis(r) for r in rs if r["effect"] == "improved"}
        if len(ds) > 1: print(f"  {name} [RXCUI {cui}] {len({r['pmcid'] for r in rs})} papers: {sorted(ds)}")
    print("== contradictory outcomes by RxNorm ingredient")
    for (cui, name), rs in sorted(by.items(), key=lambda x: x[0][1] or ""):
        eff = {r["effect"] for r in rs}
        if "improved" in eff and eff & {"no_change", "worse"}:
            print(f"  {name}: " + "; ".join(sorted({f"{dis(r)}={r['effect']} ({r['pmcid']})" for r in rs})))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sp = ap.add_subparsers(dest="cmd", required=True)
    sp.add_parser("sync"); sp.add_parser("build"); sp.add_parser("graph"); sp.add_parser("graph-ids")
    s = sp.add_parser("search"); s.add_argument("query"); s.add_argument("-k", type=int, default=5)
    a = ap.parse_args()
    {"sync": sync, "build": build, "graph": graph, "graph-ids": graph_ids}.get(a.cmd, lambda: search(a.query, a.k))()
