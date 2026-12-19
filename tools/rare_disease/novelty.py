#!/usr/bin/env python3
"""Sanity-check drug/disease signals against PubMed and ClinicalTrials.gov.

Literature-mined research hypotheses, never treatment advice. Counts only: a high
count means the pairing is already known, zero trials means nothing is registered.
Stdlib only; NCBI E-utilities (no key, kept under 3 requests/s) and ClinicalTrials.gov v2.

  python3 tools/rare_disease/novelty.py   -> data/novelty_checks.json
"""
import json, os, time, urllib.parse, urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "data", "novelty_checks.json")
EU = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi"
CT = "https://clinicaltrials.gov/api/v2/studies"

# (drug, disease search term, where we saw it, status in our data, a known-answer control?)
SIGNALS = [
    ("tocilizumab", "Cogan syndrome", "PMC10713379", "first read, waiting for 2nd reader", False),
    ("tocilizumab", "Castleman disease", "PMC3896700", "first read; improved then relapse", False),
    ("propranolol", "choroidal hemangioma", "PMC3072177", "first read", False),
    ("propranolol", "periocular capillary hemangioma", "PMC4738669", "first read", False),
    ("budesonide", "eosinophilic gastroenteritis", "PMC7578595", "first read", False),
    ("sildenafil", "pulmonary Langerhans cell histiocytosis", "PMC3312260", "agreed lead", False),
    ("cyclosporine", "eosinophilic fasciitis", "PMC2995928", "agreed lead", False),
    ("bevacizumab", "testicular serous carcinoma", "PMC11968363", "first read (report later released)", False),
    ("risankizumab", "circinate psoriasis", "PMC9210041", "first read", False),
    ("ofatumumab", "acquired angioedema", "PMC3575201", "first read", False),
    ("spironolactone", "hypokalemic periodic paralysis", "PMC2808567", "first read", False),
    ("tafamidis", "cardiac amyloidosis pericardial effusion", "PMC10628602", "first read", False),
    ("pregabalin", "erythromelalgia", "PMC3531944", "first read", False),
    ("sirolimus", "lymphangioleiomyomatosis", "PMC4541764", "control: approved use", True),
    ("miglustat", "Niemann-Pick disease type C", "PMC3465012, PMC4359492", "control: approved use (EU)", True),
    ("imatinib", "dermatofibrosarcoma protuberans", "PMC4808742, PMC4179866, PMC3599709", "control: approved use", True),
]


def get(url):
    for i in range(4):
        try:
            return json.loads(urllib.request.urlopen(url, timeout=30).read())
        except Exception:
            time.sleep(2 * (i + 1))
    return None


def pubmed(term):
    time.sleep(0.4)
    r = get(f"{EU}?db=pubmed&retmode=json&retmax=5&term={urllib.parse.quote(term)}")
    es = (r or {}).get("esearchresult") or {}
    return int(es.get("count", 0)), es.get("idlist", [])


def trials(drug, disease):
    r = get(f"{CT}?query.intr={urllib.parse.quote(drug)}&query.cond={urllib.parse.quote(disease)}"
            "&countTotal=true&pageSize=10&fields=NCTId,OverallStatus,Phase,BriefTitle")
    out = []
    for s in (r or {}).get("studies", []):
        p = s.get("protocolSection", {})
        out.append({"nct": p.get("identificationModule", {}).get("nctId"),
                    "title": p.get("identificationModule", {}).get("briefTitle"),
                    "status": p.get("statusModule", {}).get("overallStatus"),
                    "phase": (p.get("designModule", {}) or {}).get("phases")})
    return (r or {}).get("totalCount", 0), out


def main():
    res = []
    for drug, dis, seen, status, control in SIGNALS:
        pair = f'("{drug}"[tiab]) AND ("{dis}"[tiab] OR "{dis}"[MeSH Terms])'
        n_all, ids = pubmed(pair)
        n_neg, neg_ids = pubmed(pair + " AND (ineffective[tiab] OR failure[tiab] OR refractory[tiab] OR worsen*[tiab] OR \"no response\"[tiab])")
        n_trial, _ = pubmed(pair + " AND (clinicaltrial[pt] OR randomized controlled trial[pt])")
        ct_n, ct = trials(drug, dis)
        verdict = ("known (approved or well studied)" if n_trial or ct_n >= 2 or n_all >= 50 else
                   "reported in a few cases" if n_all >= 3 else "rare in the literature" if n_all else "no PubMed hits for this phrasing")
        res.append({"drug": drug, "disease": dis, "seen_in": seen, "our_status": status, "control": control,
                    "pubmed_pairs": n_all, "pubmed_sample_pmids": ids, "pubmed_negative_wording": n_neg,
                    "pubmed_negative_sample_pmids": neg_ids, "pubmed_trials": n_trial,
                    "clinicaltrials_gov": ct_n, "trials": ct, "reading": verdict, "query": pair})
        print(f"{drug:15} {dis:42} pubmed={n_all:5} neg={n_neg:4} trials_pub={n_trial:3} ctgov={ct_n:3}  {verdict}")
    json.dump({"note": "Counts from PubMed and ClinicalTrials.gov on the date below. Research hypotheses only, never treatment advice.",
               "checked_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "signals": res},
              open(OUT, "w"), indent=1, ensure_ascii=False)


if __name__ == "__main__":
    main()
