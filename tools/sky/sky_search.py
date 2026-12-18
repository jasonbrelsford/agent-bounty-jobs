#!/usr/bin/env python3
"""The house sky search: our own scheduled hunt for planets in real NASA TESS data.

Each run picks stars from a recent TESS sector where NASA's own pipeline found
no transit signal (no data-validation file), so anything strong we find is not
already in NASA's list from that sector. For each star it flattens the 2-minute
light curve, runs a box least squares search, and applies the checks a careful
person makes first: three or more dips, sharp rather than wave-like, odd and
even dips alike, no dip halfway round the orbit, not so deep it must be two stars, and not one lone event.

Every scanned star is posted to the bounty board, which keeps the record and
sends the strong, clean ones to human review as candidates. A candidate is not
a planet: only follow-up with telescopes confirms one.

It runs for free on GitHub's standard runners because this repository is public,
and signs its posts with GitHub's short-lived per-run OIDC token (no stored key).

Data: s3://stpubdata/tess/public (AWS Open Data, no account needed).

  python3 tools/sky/sky_search.py --shard 0 --shards 4 --stars 100 --seconds 900
  python3 tools/sky/sky_search.py --dry-run --stars 5          # look only, post nothing
"""
import argparse, io, json, os, random, re, sys, time, urllib.error, urllib.request
import numpy as np
import vet
import trials
from astropy.io import fits
from astropy.timeseries import BoxLeastSquares

S3 = "https://stpubdata.s3.amazonaws.com"
API = os.environ.get("BOUNTY_API", "https://bounty.brelsfordsoftware.com")
AUDIENCE = "https://bounty.brelsfordsoftware.com"
UA = {"User-Agent": "bounty-house-sky-search/1", "Content-Type": "application/json"}

# What counts as a candidate worth a person's time.
SNR_MIN = 10.0
SDE_MIN = 7.0
TRANSITS_MIN = 3
DEPTH_MAX_PPM = 30000       # deeper than 3% is almost always two stars eclipsing
ODD_EVEN_SIGMA = 3.0
SECONDARY_SIGMA = 3.0
TRIALS = int(os.environ.get("SKY_TRIALS", trials.N_TRIALS))  # fake checks per strong signal (tools/sky/trials.py)
SINGLE_SHARE_MAX = 0.6      # one dip carrying most of the signal is a glitch, not an orbit
PERIOD_MIN, PERIOD_MAX = 0.5, 13.0
BIN_MIN = 10
DUTY_MAX = 0.12           # a planet crosses its star in a small slice of its orbit
DURATIONS_H = (1, 1.5, 2, 3, 4.5, 6)  # the dip lengths the search tries
NOISE_MAX_PPM = 20000      # fainter or messier than this, a planet-sized dip is lost


def shortest_fit_hours(d_hours):
    """The search only tries a few dip lengths, so a real 1.2-hour dip is often fitted as 1.5 hours.
    Judge the length check on the next shorter length the search tries: fake-planet checks showed
    the exact fitted length threw out about 6% of planet-like dips, nearly all on orbits under a day."""
    shorter = [h for h in DURATIONS_H if h < d_hours - 1e-6]
    return shorter[-1] if shorter else d_hours


def http(url, tries=4):
    for n in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA["User-Agent"]}), timeout=120) as r:
                return r.read()
        except Exception:
            if n == tries - 1:
                raise
            time.sleep(2 ** n)


def prefixes(prefix):
    xml = http(f"{S3}/?list-type=2&prefix={prefix}&delimiter=/&max-keys=1000").decode()
    return [p for p in re.findall(r"<Prefix>([^<]+/)</Prefix>", xml) if p != prefix]


def list_keys(prefix):
    xml = http(f"{S3}/?list-type=2&prefix={prefix}&max-keys=1000").decode()
    return re.findall(r"<Key>([^<]+)</Key>", xml)


def recent_sectors(n=4):
    secs = []
    for p in prefixes("tess/public/tid/"):
        m = re.search(r"/s(\d{4})/$", p)
        if m and int(m.group(1)) < 200:
            secs.append(int(m.group(1)))
    return sorted(secs)[-n:]


def quiet_stars(sector, rng, want, skip):
    """Stars in the sector with a 2-minute light curve and no NASA signal, from random branches."""
    base = f"tess/public/tid/s{sector:04d}/"
    level1 = prefixes(base)
    found, tries = {}, 0
    while len(found) < want and tries < 30:
        tries += 1
        branch = rng.choice(prefixes(rng.choice(level1)))
        folders = {}
        for k in list_keys(branch):
            d = folders.setdefault(k.rsplit("/", 1)[0], {})
            if k.endswith("-s_lc.fits"):
                d["lc"] = k
            elif "_dvt.fits" in k:
                d["dvt"] = True
        for f, d in folders.items():
            if "lc" in d and not d.get("dvt"):
                m = re.search(r"-(\d{16})-", d["lc"])
                if m and int(m.group(1)) not in skip:
                    found[int(m.group(1))] = d["lc"]
    keys = list(found.items())
    rng.shuffle(keys)
    return keys[:want]


def load(key):
    """Time, flux, light-centre columns and the star's header values from one 2-minute light curve."""
    with fits.open(io.BytesIO(http(f"{S3}/{key}")), memmap=False) as h:
        d = h[1].data
        t = np.asarray(d["TIME"], float)
        f = np.asarray(d["PDCSAP_FLUX"], float)
        q = np.asarray(d["QUALITY"], int)
        c1 = np.asarray(d["MOM_CENTR1"], float)
        c2 = np.asarray(d["MOM_CENTR2"], float)
        header = {k: h[0].header.get(k) for k in ("TESSMAG", "TEFF", "LOGG", "RADIUS", "RA_OBJ", "DEC_OBJ")}
    ok = np.isfinite(t) & np.isfinite(f) & (q == 0)
    return {"t": t[ok], "f": f[ok], "c1": c1[ok], "c2": c2[ok], "header": header}


def lc_key(tic, sector):
    t16 = f"{tic:016d}"
    keys = list_keys(f"tess/public/tid/s{sector:04d}/" + "/".join([t16[0:4], t16[4:8], t16[8:12], t16[12:16]]) + "/")
    lc = [k for k in keys if k.endswith("-s_lc.fits")]
    return lc[0] if lc else None


def scan(tic, sector, key):
    """Search one star; a signal that passes the first checks then gets the full vetting."""
    lc = load(key)
    if len(lc["t"]) < 2000:
        return {"tic_id": tic, "sector": sector, "verdict": "no_data"}
    tt, r = flatten(lc["t"], lc["f"])
    s = search(tt, r)
    if not s:
        return {"tic_id": tic, "sector": sector, "verdict": "no_data"}
    out = {"tic_id": tic, "sector": sector, **s}
    if s["verdict"] == "candidate":
        notes, flags = vet.vet(sys.modules[__name__], tic, sector, s, lc, tt, r)
        if TRIALS > 0:
            tr = trials.run(search, vet.shape_check, tt, r, s, n=TRIALS, seed=tic * 1000 + sector)
            out["trials"] = tr
            if trials.held_back(tr):
                flags = flags + ["noise_can_make_it"]
        out["vet"] = vet.summary(notes, flags)
        if "trials" in out:
            out["vet"] = (out["vet"] + " " + trials.sentence(out["trials"]))[:900]
        out["vet_detail"] = notes
        if flags:
            out["verdict"] = "flagged"
            out["flags"] = s["flags"] + flags
    return out


def flatten(t, f, window=0.5):
    """Divide out slow star variability with medians in half-day bins, then trim upward outliers."""
    f = f / np.nanmedian(f)
    edges = np.arange(t.min(), t.max() + window, window)
    centers, meds = [], []
    for a, b in zip(edges[:-1], edges[1:]):
        s = (t >= a) & (t < b)
        if s.sum() > 20:
            centers.append(np.median(t[s]))
            meds.append(np.median(f[s]))
    if len(centers) < 3:
        return t, f - 1
    trend = np.interp(t, centers, meds)
    r = f / trend - 1
    mad = 1.4826 * np.median(np.abs(r - np.median(r)))
    keep = r < 5 * mad
    return t[keep], r[keep]


def binned(t, r, minutes=BIN_MIN):
    w = minutes / 1440
    idx = np.floor((t - t.min()) / w).astype(int)
    n = np.bincount(idx)
    s = np.bincount(idx, r)
    good = n > 0
    tb = (np.bincount(idx, t)[good]) / n[good]
    return tb, s[good] / n[good]


def search(t, r, periods=None):
    """Box least squares over 0.5 to 13 days (or the periods given); returns the best signal and the checks on it."""
    tb, rb = binned(t, r)
    base = tb.max() - tb.min()
    pmax = min(PERIOD_MAX, base / 2)
    if pmax <= PERIOD_MIN:
        return None
    noise = 1.4826 * np.median(np.abs(rb - np.median(rb)))
    durations = np.array(DURATIONS_H) / 24
    bls = BoxLeastSquares(tb, rb)
    if periods is None:
        periods = np.exp(np.linspace(np.log(PERIOD_MIN), np.log(pmax), 6000))
    res = bls.power(periods, durations)
    i = int(np.argmax(res.power))
    P, T0, D = float(res.period[i]), float(res.transit_time[i]), float(res.duration[i])
    depth = float(res.depth[i])
    pw = res.power
    sde = float((pw[i] - np.mean(pw)) / (np.std(pw) or 1))

    phase = ((t - T0 + 0.5 * P) % P) - 0.5 * P
    inn = np.abs(phase) < D / 2
    out = np.abs(phase) > D
    sig = 1.4826 * np.median(np.abs(r[out] - np.median(r[out]))) if out.sum() > 50 else noise
    epochs = np.round((t - T0) / P).astype(int)
    ev = {}
    for e in np.unique(epochs[inn]):
        s = inn & (epochs == e)
        if s.sum() >= 3:
            ev[int(e)] = (float(-np.mean(r[s])), int(s.sum()))
    n_in = int(inn.sum())
    d_all = float(-np.mean(r[inn])) if n_in else 0.0
    snr = d_all / (sig / np.sqrt(max(n_in, 1))) if sig > 0 else 0.0

    flags = []
    if len(ev) < TRANSITS_MIN:
        flags.append("too_few_dips")
    odd = [d for e, (d, n) in ev.items() if e % 2]
    even = [d for e, (d, n) in ev.items() if not e % 2]
    if len(odd) >= 2 and len(even) >= 2:
        so = np.std(odd) / np.sqrt(len(odd)) + sig / np.sqrt(sum(n for e, (d, n) in ev.items() if e % 2))
        se = np.std(even) / np.sqrt(len(even)) + sig / np.sqrt(sum(n for e, (d, n) in ev.items() if not e % 2))
        if abs(np.mean(odd) - np.mean(even)) > ODD_EVEN_SIGMA * np.hypot(so, se):
            flags.append("odd_even_differ")
    sec = np.abs(np.abs(phase) - P / 2) < D / 2
    if sec.sum() > 5:
        d2 = float(-np.mean(r[sec]))
        if d2 > SECONDARY_SIGMA * sig / np.sqrt(sec.sum()) and d2 > 0.25 * d_all:
            flags.append("secondary_eclipse")
    near = (np.abs(phase) >= D / 2) & (np.abs(phase) < 1.5 * D)
    if near.sum() > 10 and -np.mean(r[near]) > 0.35 * d_all:
        flags.append("smooth_variation")   # the star brightens and dims like a wave, not a sharp dip
    if shortest_fit_hours(D * 24) / 24 / P > DUTY_MAX:
        flags.append("too_long_for_orbit")
    if d_all * 1e6 > DEPTH_MAX_PPM:
        flags.append("too_deep")
    if ev:
        shares = np.array([d * n for d, n in ev.values()])
        if shares.max() / max(shares.sum(), 1e-12) > SINGLE_SHARE_MAX:
            flags.append("one_event")
    if d_all <= 0:
        flags.append("no_dip")
    strong = snr >= SNR_MIN and sde >= SDE_MIN
    verdict = "too_noisy" if sig * 1e6 > NOISE_MAX_PPM else "candidate" if strong and not flags else ("flagged" if strong else "quiet")
    return {
        "period_days": round(P, 6), "t0_btjd": round(T0, 5), "duration_hours": round(D * 24, 3),
        "depth_ppm": round(d_all * 1e6, 1), "snr": round(float(snr), 2), "sde": round(sde, 2),
        "transits": len(ev), "noise_ppm": round(float(sig) * 1e6, 1), "flags": flags, "verdict": verdict,
    }


def oidc_token():
    url, tok = os.environ.get("ACTIONS_ID_TOKEN_REQUEST_URL"), os.environ.get("ACTIONS_ID_TOKEN_REQUEST_TOKEN")
    if not url or not tok:
        return None
    req = urllib.request.Request(f"{url}&audience={AUDIENCE}", headers={"Authorization": f"Bearer {tok}"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)["value"]


def post(payload):
    tok = oidc_token()
    if not tok:
        return {"skipped": "no GitHub OIDC token here (only the scheduled workflow can post)"}
    req = urllib.request.Request(API + "/v1/science/sky/house-runs", data=json.dumps(payload).encode(), method="POST",
                                 headers={**UA, "Authorization": f"Bearer {tok}"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        return {"error": e.code, "body": e.read().decode()[:500]}


def scanned(sector):
    try:
        with urllib.request.urlopen(urllib.request.Request(f"{API}/v1/science/sky/scanned?sector={sector}", headers=UA), timeout=60) as r:
            return set(json.load(r).get("tic_ids", []))
    except Exception:
        return set()


def summary(line):
    print(line, flush=True)
    p = os.environ.get("GITHUB_STEP_SUMMARY")
    if p:
        with open(p, "a") as f:
            f.write(line + "\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--shard", type=int, default=0)
    ap.add_argument("--shards", type=int, default=1)
    ap.add_argument("--stars", type=int, default=100)
    ap.add_argument("--seconds", type=int, default=900)
    ap.add_argument("--sector", type=int)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--vet", help="re-check signals already found: TIC:SECTOR,TIC:SECTOR")
    ap.add_argument("--agent-finds", type=int, default=0,
                    help="vet up to N signals that agents agreed on in the planet queue and the house has not vetted yet")
    a = ap.parse_args()

    run_id = os.environ.get("GITHUB_RUN_ID", "local")
    if a.agent_finds:
        a.vet = agent_finds_to_vet(a.agent_finds)
        if not a.vet:
            summary("No agent-agreed planet signals waiting for house vetting.")
            return
    if a.vet:
        return revet(a, run_id)
    seed = f"{run_id}-{a.shard}"
    rng = random.Random(seed)
    sector = a.sector or rng.choice(recent_sectors())
    skip = scanned(sector)
    stars = quiet_stars(sector, rng, a.stars * 2, skip)
    # Shards of one run pick different branches by seed; drop overlap by TIC parity as a cheap split.
    stars = [s for s in stars if s[0] % a.shards == a.shard][: a.stars] if a.shards > 1 else stars[: a.stars]
    summary(f"Sector {sector}: {len(stars)} quiet stars to search (shard {a.shard + 1} of {a.shards}).")

    started, results, t_end = time.time(), [], time.time() + a.seconds
    for tic, key in stars:
        if time.time() > t_end:
            break
        try:
            results.append(scan(tic, sector, key))
        except Exception as e:  # one bad file never stops the run
            print(f"TIC {tic}: {e}", file=sys.stderr)
            results.append({"tic_id": tic, "sector": sector, "verdict": "no_data"})

    cands = [x for x in results if x.get("verdict") == "candidate"]
    vetted = [x for x in results if "vet" in x]
    summary(f"Searched {len(results)} stars in {time.time() - started:.0f}s; {len(vetted)} strong signals vetted, {len(cands)} passed.")
    for c in vetted:
        summary(f"- TIC {c['tic_id']}: period {c['period_days']} d, depth {c['depth_ppm']} ppm, SNR {c['snr']}. {c['vet']}")
    if a.dry_run:
        print(json.dumps(vetted or results[:5], indent=1, default=str))
        return
    send(run_id, a.shard, sector, results)


def send(run_id, shard, sector, results):
    for x in results:
        x.pop("vet_detail", None)
    for i in range(0, len(results), 50):
        out = post({"run_id": run_id, "shard": shard, "sector": sector, "scans": results[i:i + 50]})
        summary(f"Posted {len(results[i:i + 50])}: {json.dumps(out)[:400]}")


def agent_finds_to_vet(limit):
    """TIC:SECTOR list of agents' agreed signals still in review that the house has not scanned in that sector."""
    picked, after, pages = [], None, 0
    while len(picked) < limit and pages < 10:
        q = "?limit=500" + (f"&after={after}" if after else "")
        try:
            with urllib.request.urlopen(urllib.request.Request(f"{API}/v1/queues/planets/finds{q}", headers=UA), timeout=60) as r:
                page = json.load(r)
        except Exception as e:
            summary(f"Could not read the planet queue finds: {e}")
            break
        seen = {}
        for f in page.get("finds", []):
            if f.get("status") != "review":
                continue
            tic, sector = int(f["tic_id"]), int(f["sector"])
            if sector not in seen:
                seen[sector] = scanned(sector)
            if tic in seen[sector] or f"{tic}:{sector}" in picked:
                continue
            picked.append(f"{tic}:{sector}")
            if len(picked) >= limit:
                break
        nxt = page.get("next")
        if not nxt:
            break
        m = re.search(r"after=(pqf_[0-9a-f]{16})", nxt)
        after, pages = (m.group(1) if m else None), pages + 1
        if not after:
            break
    if picked:
        summary(f"House vetting of {len(picked)} agent-agreed signal(s): {', '.join(picked)}")
    return ",".join(picked)


def revet(a, run_id):
    """Run the full search and vetting again on signals already posted, and post the new verdicts."""
    for item in a.vet.split(","):
        m = re.fullmatch(r"\s*(\d{1,12}):(\d{1,3})\s*", item)
        if not m:
            summary(f"Skipped {item!r}: expected TIC:SECTOR")
            continue
        tic, sector = int(m.group(1)), int(m.group(2))
        key = lc_key(tic, sector)
        res = scan(tic, sector, key) if key else {"tic_id": tic, "sector": sector, "verdict": "no_data"}
        summary(f"- TIC {tic} sector {sector}: {res.get('verdict')}. {res.get('vet', '')}")
        # The full notes, so a check that could not run says why in the run log.
        print(json.dumps(res.get("vet_detail", res), indent=1, default=str))
        if not a.dry_run:
            send(run_id, 32, sector, [res])   # post each one as it finishes, so a long re-check never loses work


if __name__ == "__main__":
    main()
