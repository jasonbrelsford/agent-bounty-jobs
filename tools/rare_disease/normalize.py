#!/usr/bin/env python3
"""Map lead drugs to RxNorm ingredients and diseases to MONDO (with Orphanet xrefs).

Literature-mined research leads for human review, never treatment advice.
Stdlib only. Uses public NIH RxNav and EBI OLS4 APIs, no key. Raw strings are kept;
every match carries its score so a human can see weak ones.

  python3 tools/rare_disease/normalize.py   # reads data/d1_leads_verified.json
  -> data/d1_leads_normalized.jsonl, data/d1_leads_normalized.csv, data/norm_cache.json
"""
import csv, difflib, json, os, re, time, urllib.parse, urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DATA = os.path.join(ROOT, "data")
CACHE = os.path.join(DATA, "norm_cache.json")
RX = "https://rxnav.nlm.nih.gov/REST"
OLS = "https://www.ebi.ac.uk/ols4/api"
# Strings that are procedures or classes, not one drug: left unmapped on purpose.
NOT_ONE_DRUG = re.compile(r"\b(steroids?|antibiotics?|antitubercular|anti tubercular|chemotherapy|immunomodulatory|"
                          r"therapy|surgery|lavage|plasma|vaccine|diuretics?|anti ?fungal|medicines?)\b|\band\b|,", re.I)
# Brand names, abbreviations and misspellings RxNav's approximate match gets wrong.
DRUG_ALIASES = {"solumedrol": "methylprednisolone", "solu-medrol": "methylprednisolone", "tazocin": "piperacillin / tazobactam",
                "s 1": "tegafur / gimeracil / oteracil", "s-1": "tegafur / gimeracil / oteracil", "immunoglobulin": "immune globulin",
                "intravenous immunoglobulin": "immune globulin", "ivig": "immune globulin", "amoxicillin clavulanate": "amoxicillin / clavulanate",
                "imipenem cilastatin": "imipenem / cilastatin", "piperacillin sulbactam": "piperacillin / sulbactam",
                "methyl-prednisone": "methylprednisolone", "decarbazine": "dacarbazine", "t pa": "alteplase", "co-trimoxazole": "sulfamethoxazole / trimethoprim",
                "trimethoprim-sulfamethoxazole": "sulfamethoxazole / trimethoprim", "c1-inh concentrate": "C1 esterase inhibitor",
                "c1 inh concentrate": "C1 esterase inhibitor", "r-chop": None}
DISEASE_CUT = re.compile(r"\s+(associated with|secondary to|due to|caused by|presenting|arising|with|in|of the|after|during|from)\s+.*$", re.I)
STOP = {"syndrome", "disease", "disorder", "primary", "secondary", "acute", "chronic", "severe", "adult", "onset", "infantile", "type"}


def get(url):
    for i in range(4):
        try:
            return json.loads(urllib.request.urlopen(url, timeout=30).read())
        except Exception:
            time.sleep(1.5 * (i + 1))
    return None


def clean_drug(s):
    s = re.sub(r"\([^)]*\)", " ", s.lower())
    s = re.sub(r"\b(mesylate|hydrochloride|sodium succinate|acetate|oral|intravenous|iv|topical|high dose|high-dose)\b", " ", s)
    return re.sub(r"\s+", " ", s.replace("/", " / ")).strip()


def ingredients_of(cui):
    rel = get(f"{RX}/rxcui/{cui}/related.json?tty=IN+PIN")
    groups = ((rel or {}).get("relatedGroup") or {}).get("conceptGroup") or []
    return [cp for g in groups for cp in (g.get("conceptProperties") or [])]


def ingredient(term):
    """One RxNorm ingredient (rxcui, name, score) for one drug name. Exact/normalized name first, then approximate."""
    ex = get(f"{RX}/rxcui.json?name={urllib.parse.quote(term)}&search=2")
    ids = ((ex or {}).get("idGroup") or {}).get("rxnormId") or []
    cands, score = [], 100.0
    for cui in ids[:3]:
        cands += ingredients_of(cui)
    if not cands:
        a = get(f"{RX}/approximateTerm.json?term={urllib.parse.quote(term)}&maxEntries=4")
        c = ((a or {}).get("approximateGroup") or {}).get("candidate") or []
        for x in c[:4]:
            cands += ingredients_of(x["rxcui"])
        score = float(c[0].get("score") or 0) if c else 0
    if not cands: return None
    best = max(cands, key=lambda cp: difflib.SequenceMatcher(None, term.lower(), cp["name"].lower()).ratio())
    sim = difflib.SequenceMatcher(None, term.lower(), best["name"].lower()).ratio()
    return (best["rxcui"], best["name"], round(min(score, sim * 100), 1))


def rxnorm(raw, cache):
    k = "rx:" + raw.lower()
    if k in cache: return cache[k]
    out = {"rxcui": None, "rxnorm_name": None, "rx_score": None, "rx_note": None}
    if NOT_ONE_DRUG.search(raw):
        out["rx_note"] = "class, regimen or non-drug; left unmapped"
    else:
        alias = DRUG_ALIASES.get(raw.lower().strip(), "")
        if alias is None:
            cache[k] = {**out, "rx_note": "regimen name; left unmapped"}; return cache[k]
        term = clean_drug(alias or raw)
        parts = [p.strip() for p in term.split(" / ") if p.strip()]
        ins = []
        for p in parts:
            ing = ingredient(p)
            if ing: ins.append(ing)
        if ins:
            out.update(rxcui="+".join(i[0] for i in ins), rxnorm_name=" / ".join(str(i[1]) for i in ins),
                       rx_score=min(i[2] for i in ins))
            if min(i[2] for i in ins) < 60: out["rx_note"] = "name differs from the RxNorm ingredient; check"
        else:
            out["rx_note"] = "no RxNorm match"
    cache[k] = out
    return out


def mondo(raw, cache):
    k = "mondo:" + raw.lower()
    if k in cache: return cache[k]
    out = {"mondo_id": None, "mondo_label": None, "orphanet": None, "mondo_note": None}
    base = re.sub(r"\([^)]*\)", " ", raw).strip()
    tries = [base]
    short = DISEASE_CUT.sub("", base).strip()
    if short and short != base: tries.append(short)
    docs = []
    for t in tries:
        r = get(f"{OLS}/search?q={urllib.parse.quote(t)}&ontology=mondo&rows=1&fieldList=obo_id,label,iri")
        docs = ((r or {}).get("response") or {}).get("docs") or []
        if docs and str(docs[0].get("obo_id", "")).startswith("MONDO:"): break
        docs = []
    if docs:
        out.update(mondo_id=docs[0]["obo_id"], mondo_label=docs[0].get("label"))
        iri = urllib.parse.quote(urllib.parse.quote(docs[0]["iri"], safe=""), safe="")
        t = get(f"{OLS}/ontologies/mondo/terms/{iri}")
        xr = [x for x in ((t or {}).get("annotation") or {}).get("database_cross_reference", []) if str(x).startswith("Orphanet:")]
        out["orphanet"] = xr[0] if xr else None
        kw = lambda x: {w.rstrip("s") for w in re.findall(r"[a-z]{4,}", x.lower().replace("ae", "e")) if w not in STOP}
        lab, rw = kw(out["mondo_label"] or ""), kw(raw)
        if not lab or not lab <= rw:
            out["mondo_note"] = "MONDO label words not all in the raw disease; check" if lab & rw else "label shares no key word with the raw disease; check"
    else:
        out["mondo_note"] = "no MONDO match"
    cache[k] = out
    return out


def main():
    leads = json.load(open(os.path.join(DATA, "d1_leads_verified.json")))["leads"]
    cache = json.load(open(CACHE)) if os.path.exists(CACHE) else {}
    rows = []
    for i, l in enumerate(leads):
        r = {"lead_id": l["id"], "pmcid": l["pmcid"], "paper": l["paper"], "drug_raw": l["drug"], "disease_raw": l["disease"],
             "effect": l["effect"], "quote": l["quote"], "paper_sha256": l["paper_sha256_computed"], "quote_exact": l["quote_exact"]}
        r.update(rxnorm(l["drug"], cache)); r.update(mondo(l["disease"], cache))
        rows.append(r)
        if i % 20 == 0: json.dump(cache, open(CACHE, "w"), indent=0, sort_keys=True)
    json.dump(cache, open(CACHE, "w"), indent=0, sort_keys=True)
    with open(os.path.join(DATA, "d1_leads_normalized.jsonl"), "w") as f:
        for r in rows: f.write(json.dumps(r, ensure_ascii=False) + "\n")
    with open(os.path.join(DATA, "d1_leads_normalized.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0])); w.writeheader(); w.writerows(rows)
    n = len(rows)
    print(f"{n} leads | drug mapped {sum(1 for r in rows if r['rxcui'])} | disease mapped {sum(1 for r in rows if r['mondo_id'])} "
          f"| orphanet {sum(1 for r in rows if r['orphanet'])} | flagged {sum(1 for r in rows if r['rx_note'] or r['mondo_note'])}")


if __name__ == "__main__":
    main()
