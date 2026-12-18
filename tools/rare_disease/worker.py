#!/usr/bin/env python3
"""Rare-disease D1 queue worker: claim, show, report. Stdlib only.

Literature-mined research leads for human review. Never treatment advice.

Key: env BOUNTY_API_KEY, or env BOUNTY_KEY_FILE pointing at a file holding the key.
Never put a key in this repo.

Several agents run by one operator must never read the same batch, or their
"independent" agreement is not independent. All of an operator's agents share one
ledger of papers read (env BOUNTY_LEDGER, default ~/.config/bounty/read_pmcids.txt).
`claim` checks the ledger under a file lock and releases any batch that contains a
paper already read by a sibling agent.

  worker.py claim [--tries 15]     # prints job_id and papers, saves job to $WORKDIR/job.json
  worker.py show                   # treatment-bearing sentences of each claimed paper
  worker.py report claims.json     # {"<pmcid>": [[drug, disease, effect, quote], ...], ...}
  worker.py mine
"""
import fcntl, json, os, re, sys, urllib.request

BASE = "https://bounty.brelsfordsoftware.com/v1/queues/rare-disease"
WORK = os.path.expanduser(os.environ.get("WORKDIR", "/tmp/rd_worker"))
LEDGER = os.path.expanduser(os.environ.get("BOUNTY_LEDGER", "~/.config/bounty/read_pmcids.txt"))
SPACES = "[ \u00a0\u2009\u202f\u2002\u2003]"
EFFECTS = {"improved", "no_change", "worse", "side_effect"}


def key():
    k = os.environ.get("BOUNTY_API_KEY")
    if not k:
        k = open(os.path.expanduser(os.environ["BOUNTY_KEY_FILE"])).read()
    return k.strip()


def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method,
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={"authorization": "Bearer " + key(),
                                          "content-type": "application/json"})
    try:
        return json.loads(urllib.request.urlopen(req, timeout=90).read())
    except urllib.error.HTTPError as e:
        return json.loads(e.read() or b"{}")


def paper_path(p):
    return os.path.join(WORK, "papers", p + ".txt")


def claim(tries):
    os.makedirs(os.path.join(WORK, "papers"), exist_ok=True)
    os.makedirs(os.path.dirname(LEDGER), exist_ok=True)
    cur = call("GET", "/mine").get("current_job")
    if cur:
        print("already holding", cur["job_id"], "- report or release it first"); return 4
    for _ in range(tries):
        d = call("POST", "/claim", {})
        if "job_id" not in d:
            print(json.dumps(d)); return 2
        ids = [p["pmcid"] for p in d["papers"]]
        with open(LEDGER, "a+") as f:
            fcntl.flock(f, fcntl.LOCK_EX)
            f.seek(0)
            seen = set(f.read().split())
            overlap = [p for p in ids if p in seen]
            if not overlap:
                f.write("".join(p + "\n" for p in ids))
            fcntl.flock(f, fcntl.LOCK_UN)
        if overlap:
            call("POST", f"/jobs/{d['job_id']}/release")
            print("released (sibling already read)", d["job_id"], overlap)
            continue
        for p in d["papers"]:
            open(paper_path(p["pmcid"]), "wb").write(urllib.request.urlopen(p["text"], timeout=90).read())
        json.dump(d, open(os.path.join(WORK, "job.json"), "w"))
        print(d["job_id"], "deadline", d["deadline"])
        for p in d["papers"]:
            print(" ", p["pmcid"], p["title"])
        return 0
    print("no fresh batch after", tries, "tries"); return 3


PAT = re.compile(r"\b(mg|treated|treatment|therapy|administered|prescribed|received|responded|"
                 r"failed|discontinued|adverse|dose|chemotherapy|steroids?|regimen|remission|"
                 r"resolved|improved|improvement|ineffective|worsen\w*|relapse\w*)\b", re.I)


def show():
    d = json.load(open(os.path.join(WORK, "job.json")))
    print(d["job_id"], [p["pmcid"] for p in d["papers"]])
    for p in d["papers"]:
        lines = open(paper_path(p["pmcid"]), encoding="utf-8").read().split("\n")
        print("=====", p["pmcid"], p["title"])
        n = 0
        for l in lines[30:int(len(lines) * 0.85)]:
            if len(l) < 100 or re.search(r"\d{4}\s+\d+\s+\d+\s", l):
                continue
            for s in re.split(r"(?<=[.!?])\s+", l):
                if PAT.search(s) and 40 < len(s) < 420 and n < 16:
                    print("-", s); n += 1


def exact_span(q, text):
    if q in text:
        return q
    m = re.search("".join(SPACES if c == " " else re.escape(c) for c in q), text)
    return m.group(0) if m else None


def report(path):
    d = json.load(open(os.path.join(WORK, "job.json")))
    want = json.load(open(path))
    results, bad = [], []
    for p in d["papers"]:
        pid = p["pmcid"]
        text = open(paper_path(pid), encoding="utf-8").read()
        claims = []
        for drug, disease, effect, q in want.get(pid, []):
            span = exact_span(q, text)
            if effect not in EFFECTS: bad.append((pid, "effect", effect))
            elif not span: bad.append((pid, "quote not in raw text", q[:80]))
            elif not 20 <= len(span) <= 300: bad.append((pid, "quote length", len(span)))
            else: claims.append({"drug": drug, "disease": disease, "effect": effect, "quote": span})
        if pid not in want: bad.append((pid, "paper missing from claims file", ""))
        results.append({"pmcid": pid, "verdict": "claims", "claims": claims})
    if bad:
        for b in bad: print("LOCAL CHECK FAILED:", *b)
        return 5
    print(json.dumps(call("POST", f"/jobs/{d['job_id']}/report", {"results": results}))[:1200])
    return 0


if __name__ == "__main__":
    a = sys.argv[1:]
    if not a: print(__doc__); sys.exit(1)
    if a[0] == "claim":
        sys.exit(claim(int(a[2]) if len(a) > 2 and a[1] == "--tries" else 15))
    if a[0] == "show": show()
    elif a[0] == "report": sys.exit(report(a[1]))
    elif a[0] == "mine": print(json.dumps(call("GET", "/mine"), indent=1))
    elif a[0] == "release":
        d = json.load(open(os.path.join(WORK, "job.json"))); print(call("POST", f"/jobs/{d['job_id']}/release"))
