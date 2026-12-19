#!/usr/bin/env python3
"""Export every rare-disease lead as an open dataset for vector databases and analysis.

Literature-mined research hypotheses for human review, never treatment advice.
Stdlib only. Reads the public leads feed, adds RxNorm/MONDO/Orphanet ids from
normalize.py's cache (looking up new names over the public NIH/EBI APIs), and writes:

  data/exports/rare_disease_leads.jsonl   one lead per line, with embed_text
  data/exports/rare_disease_leads.csv     same rows, flat
  data/exports/manifest.json              counts, source, export time, schema version

embed_text matches the text Bounty's own Vectorize index embeds (src/queues/lead-memory.ts
leadText), so vectors built from this file line up with the live index.

  python3 tools/rare_disease/export.py
"""
import csv, hashlib, json, os, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
OUT = os.path.join(ROOT, "data", "exports")
FEED = "https://bounty.brelsfordsoftware.com/v1/queues/rare-disease/leads?limit=500"
QUOTE_CHARS = 400  # MEMORY.quote_chars in src/queues/lead-memory.ts
SCHEMA = "bounty-rare-disease-leads/1"
sys.path.insert(0, HERE)
import normalize  # noqa: E402  (RxNorm / MONDO lookups with a shared cache)


def fetch_all():
    leads, url = [], FEED
    while url:
        d = json.loads(urllib.request.urlopen(url, timeout=60).read())
        leads += d["leads"]
        url = (FEED.split("?")[0] + d["next"]) if d.get("next") else None
    return leads


def main():
    os.makedirs(OUT, exist_ok=True)
    cache = json.load(open(normalize.CACHE)) if os.path.exists(normalize.CACHE) else {}
    rows = []
    for l in fetch_all():
        rx, mo = normalize.rxnorm(l["drug"], cache), normalize.mondo(l["disease"], cache)
        rows.append({
            "id": l["id"], "pmcid": l["pmcid"], "pmid": l["pmid"], "paper": l["paper"],
            "drug": l["drug"], "disease": l["disease"], "effect": l["effect"], "quote": l["quote"],
            "embed_text": f"{l['drug']} for {l['disease']}: {l['effect']}. {l['quote'][:QUOTE_CHARS]}",
            "paper_sha256": l.get("paper_sha256"),
            "rxcui": rx["rxcui"], "rxnorm_name": rx["rxnorm_name"], "rx_note": rx["rx_note"],
            "mondo_id": mo["mondo_id"], "mondo_label": mo["mondo_label"], "orphanet": mo["orphanet"], "mondo_note": mo["mondo_note"],
            "agreed_by": l["agreed_by"], "same_operator": l.get("same_operator", False), "same_family": l.get("same_family", False),
            "status": l["status"], "screen": l.get("screen"), "screen_reason": l.get("screen_reason"),
            "screen_novelty": l.get("screen_novelty"), "triage_hints": l.get("triage_hints", []),
            "similar": [s.get("id") for s in (l.get("similar") or [])],
            "found_at": l["found_at"], "updated_at": l["updated_at"],
        })
    json.dump(cache, open(normalize.CACHE, "w"), indent=0, sort_keys=True)
    rows.sort(key=lambda r: (r["found_at"], r["id"]))
    jl = os.path.join(OUT, "rare_disease_leads.jsonl")
    with open(jl, "w") as f:
        for r in rows: f.write(json.dumps(r, ensure_ascii=False) + "\n")
    with open(os.path.join(OUT, "rare_disease_leads.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        for r in rows: w.writerow({k: (json.dumps(v) if isinstance(v, list) else v) for k, v in r.items()})
    manifest = {
        "schema": SCHEMA, "exported_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "source": FEED.split("?")[0],
        "leads": len(rows), "papers": len({r["pmcid"] for r in rows}),
        "effects": {e: sum(r["effect"] == e for r in rows) for e in ("improved", "no_change", "worse", "side_effect")},
        "with_rxcui": sum(1 for r in rows if r["rxcui"]), "with_mondo": sum(1 for r in rows if r["mondo_id"]),
        "jsonl_sha256": hashlib.sha256(open(jl, "rb").read()).hexdigest(),
        "embedding_note": "embed_text matches Bounty's live Vectorize index text (bge-small-en-v1.5, 384 dims).",
        "wording": "What published papers say happened, for human review. Never treatment advice.",
    }
    json.dump(manifest, open(os.path.join(OUT, "manifest.json"), "w"), indent=1)
    print(json.dumps({k: manifest[k] for k in ("leads", "papers", "effects", "with_rxcui", "with_mondo")}))


if __name__ == "__main__":
    main()
