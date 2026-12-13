"""Rebuild src/science/materialsdata.ts from a checkout of jasonbrelsford/superconductor-screen.

    python3 tools/materials-snapshot.py ../superconductor-screen

Keeps: every chemical system the screen has explored, the known high-Tc parent compounds it
starts from, the best candidate of the top 2,500 systems, and the latest hits list.
"""
import csv, json, re, sys

TYPE = """export type ScreenSnapshot = {
  date: string;
  metrics: { n_compounds: number; random_cv: { r2: number; mae_K: number }; grouped_cv: { r2: number; mae_K: number; mae_K_on_Tc_30K_plus: number } };
  parents: [system: string, formula: string, tc_K: number][];
  systems: string;
  top: [system: string, formula: string, pred_K: number, uncertainty_K: number, first_seen: string][];
  hits: [formula: string, pred_K: number, uncertainty_K: number, stability: string, e_above_hull_eV: number | null][];
};
"""
src = sys.argv[1]
system = lambda f: "-".join(sorted(set(re.findall(r"[A-Z][a-z]?", f))))
best, parents = {}, {}
for r in csv.DictReader(open(f"{src}/results/leaderboard.csv")):
    s, sc = r["system"], float(r["score"])
    if s not in best or sc > best[s][1]:
        best[s] = (r["formula"], sc, float(r["pred_Tc_K"]), float(r["uncertainty_K"]), r["first_seen"])
    p, t = r["parent"], float(r["parent_Tc"])
    if system(p) not in parents or t > parents[system(p)][1]:
        parents[system(p)] = (p, t)
latest = json.load(open(f"{src}/results/latest.json"))
top = sorted(best.items(), key=lambda kv: -kv[1][1])[:2500]
out = {
    "date": latest["date"], "metrics": latest["metrics"],
    "parents": sorted([[s, p, t] for s, (p, t) in parents.items()]),
    "systems": "|".join(sorted(best)),
    "top": [[s, f, round(pr, 1), round(u, 1), fs] for s, (f, sc, pr, u, fs) in top],
    "hits": [[h["formula"], h["pred_Tc_K"], h["uncertainty_K"], h["stability"], h.get("e_above_hull_eV")] for h in latest["lists"]["hits"]],
}
head = (f"// Snapshot of the public superconductor screen (github.com/jasonbrelsford/superconductor-screen),\n"
        f"// results of {out['date']}. Refresh with tools/materials-snapshot.py. Data: SuperCon via Hamidieh (2018),\n"
        "// UCI ML Repository #464; predictions are the screen's XGBoost ensemble, not measurements.\n")
open("src/science/materialsdata.ts", "w").write(head + TYPE + "export const SCREEN: ScreenSnapshot = " + json.dumps(out, separators=(",", ":")) + ";\n")
