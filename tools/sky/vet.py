"""Automatic vetting for the house sky search: the checks a careful person runs
before calling a dip a planet candidate.

Run on every signal that passes the first search checks:

  - the star:    from the light curve's own header (radius, surface gravity), would
                 the orbit sit outside the star, and would the body be planet-sized?
  - the shape:   a planet gives a flat-bottomed dip; a grazing pair of stars gives a V.
  - the pixels:  does the star's light centre move during the dip? If it does, the dip
                 is on a neighbour inside the same TESS pixels.
  - other sectors of the same star: does the dip come back at the same period and depth?
  - the star's own variability: a pulsating or spotted star brightens and dims like a wave.
                 If the dip's period is a whole multiple of that wave (or the same period), the
                 search has folded the wave's troughs together, not found a transit.
  - catalogues:  NASA's TOI list (ExoFOP), the TESS eclipsing binary catalogue
                 (Prsa et al. 2022, VizieR J/ApJS/258/16), and Gaia DR3 for neighbours
                 bright enough to make the dip themselves.

A catalogue that can't be reached is recorded as unchecked; it never passes or fails
a signal by itself.
"""
import csv, io, re, urllib.parse
import numpy as np

ARCSEC_PER_PIXEL = 21.0
A_OVER_R_MIN = 2.0          # closer than this, a planet would graze the star or be torn apart
RP_MAX_EARTH = 25.0         # bigger than about two Jupiters is a star, not a planet
V_RATIO_MAX = 2.5           # centre of the dip this many times deeper than its edges: V-shaped
CENTROID_SIGMA = 3.0
CENTROID_MIN_ARCSEC = 0.5
OTHER_SECTORS_MAX = 3
BLEND_RADIUS_ARCSEC = 42.0  # two TESS pixels
WAVE_POWER_MIN = 0.15       # share of the out-of-dip brightness changes one wave explains
WAVE_MULTIPLE_TOL = 0.01    # how close the dip's period must be to a whole multiple of the wave
WAVE_MULTIPLE_MAX = 10
WAVE_EXACT_TOL = 0.002      # a near-exact multiple counts even when the wave is weak against the noise
WAVE_EXACT_POWER_MIN = 0.03
WAVE_AMP_OF_DEPTH = 0.3     # the wave must be big enough to make the dip; a hot Jupiter's small light wave is not

TOI_CSV = "https://exofop.ipac.caltech.edu/tess/download_toi.php?sort=toi&output=csv"
# CDS first, then its official mirrors (CfA, Japan, India), so one site being down does not skip the check.
VIZIERS = ("https://vizier.cds.unistra.fr/viz-bin/asu-tsv", "https://vizier.cfa.harvard.edu/viz-bin/asu-tsv",
           "https://vizier.nao.ac.jp/viz-bin/asu-tsv", "https://vizier.iucaa.in/viz-bin/asu-tsv")

_toi = None
_sectors = None


def star_check(header, P, D, depth_ppm):
    """Orbit size and body size from the star's radius and surface gravity in the file header."""
    R, logg = header.get("RADIUS"), header.get("LOGG")
    if not R or not logg or not np.isfinite(R) or not np.isfinite(logg):
        return {}, []
    Rs = R * 6.957e8
    M = 10 ** logg / 100 * Rs ** 2 / 6.674e-11
    a = (6.674e-11 * M * (P * 86400) ** 2 / (4 * np.pi ** 2)) ** (1 / 3)
    aR = a / Rs
    dur = P * 24 / np.pi * np.arcsin(min(1.0, 1 / aR))
    rp = R * np.sqrt(max(depth_ppm, 0) / 1e6) * 109.1
    out = {"star_radius_sun": round(float(R), 2), "a_over_r": round(float(aR), 2),
           "expected_duration_hours": round(float(dur), 2), "body_radius_earth": round(float(rp), 1)}
    flags = []
    if aR < A_OVER_R_MIN:
        flags.append("orbit_too_close")
    if rp > RP_MAX_EARTH:
        flags.append("too_big_for_planet")
    return out, flags


def shape_check(t, r, P, T0, D):
    ph = ((t - T0 + 0.5 * P) % P) - 0.5 * P
    centre = np.abs(ph) < D / 4
    edge = (np.abs(ph) >= D / 4) & (np.abs(ph) < D / 2)
    if centre.sum() < 10 or edge.sum() < 10:
        return {}, []
    dc, de = -np.mean(r[centre]), -np.mean(r[edge])
    out = np.abs(ph) > 2 * D
    sig = 1.4826 * np.median(np.abs(r[out] - np.median(r[out])))
    err = sig * np.hypot(1 / np.sqrt(centre.sum()), 1 / np.sqrt(edge.sum()))
    ratio = dc / de if de > 0 else float("inf")
    flags = ["v_shaped"] if dc - de > 3 * err and ratio > V_RATIO_MAX else []
    return {"centre_depth_ppm": round(float(dc * 1e6)), "edge_depth_ppm": round(float(de * 1e6))}, flags


def variability_check(t, f, P, T0, D, depth_ppm):
    """Does the star itself vary like a wave, with the dip's period a whole multiple of it?

    Uses the raw light curve with the dips cut out, so a real transit on a quiet star leaves
    almost nothing for the wave search to find."""
    from astropy.timeseries import LombScargle
    ph = ((t - T0 + 0.5 * P) % P) - 0.5 * P
    keep = np.abs(ph) > D
    tt, ff = t[keep], f[keep] / np.median(f[keep]) - 1
    if len(tt) < 1000:
        return {}, []
    ls = LombScargle(tt, ff)
    fr, pw = ls.autopower(minimum_frequency=1 / 15, maximum_frequency=30, samples_per_peak=10)
    i = int(np.argmax(pw))
    Pw, power = 1 / fr[i], float(pw[i])
    k = P / Pw
    n = int(round(k))
    multiple = 1 <= n <= WAVE_MULTIPLE_MAX and abs(k - n) < WAVE_MULTIPLE_TOL * n
    wave = ls.model(np.linspace(0, Pw, 200), fr[i])
    amp_ppm = float(wave.max() - wave.min()) / 2 * 1e6
    out = {"wave_period_days": round(float(Pw), 5), "wave_power": round(power, 2), "dip_over_wave_period": round(float(k), 3),
           "wave_amplitude_ppm": round(amp_ppm)}
    exact = multiple and abs(k - n) < WAVE_EXACT_TOL * n
    big = amp_ppm >= WAVE_AMP_OF_DEPTH * depth_ppm
    hit = multiple and big and (power >= WAVE_POWER_MIN or (exact and power >= WAVE_EXACT_POWER_MIN))
    return out, (["star_varies"] if hit else [])


def centroid_check(t, c1, c2, P, T0, D):
    """How far the light centre moves during the dip, in arcseconds."""
    ok = np.isfinite(c1) & np.isfinite(c2)
    t, c1, c2 = t[ok], c1[ok], c2[ok]
    ph = ((t - T0 + 0.5 * P) % P) - 0.5 * P
    inn, out = np.abs(ph) < D / 2, np.abs(ph) > 2 * D
    if inn.sum() < 10 or out.sum() < 50:
        return {}, []
    dx, dy = np.mean(c1[inn]) - np.mean(c1[out]), np.mean(c2[inn]) - np.mean(c2[out])
    ex, ey = np.std(c1[out]) / np.sqrt(inn.sum()), np.std(c2[out]) / np.sqrt(inn.sum())
    shift = float(np.hypot(dx, dy) * ARCSEC_PER_PIXEL)
    err = float(np.hypot(ex, ey) * ARCSEC_PER_PIXEL) or 1e-6
    flags = ["centroid_shift"] if shift > CENTROID_SIGMA * err and shift > CENTROID_MIN_ARCSEC else []
    return {"centroid_shift_arcsec": round(shift, 3), "centroid_err_arcsec": round(err, 3)}, flags


def depth_at(t, r, P, D, steps=200):
    """Best depth at period P over all phases, with its error, for a sector we did not search."""
    best = (-1.0, 0.0)
    for ph0 in np.linspace(0, P, steps, endpoint=False):
        inn = np.abs(((t - ph0 + 0.5 * P) % P) - 0.5 * P) < D / 2
        if inn.sum() > 5:
            d = -np.mean(r[inn])
            if d > best[0]:
                best = (d, ph0)
    ph = ((t - best[1] + 0.5 * P) % P) - 0.5 * P
    inn, out = np.abs(ph) < D / 2, np.abs(ph) > 2 * D
    sig = 1.4826 * np.median(np.abs(r[out] - np.median(r[out]))) / np.sqrt(max(inn.sum(), 1))
    return float(best[0]), float(sig)


def sectors_of(sky, tic, this_sector):
    """Other sectors where NASA has a 2-minute light curve of this star."""
    global _sectors
    if _sectors is None:
        _sectors = sorted(int(m.group(1)) for p in sky.prefixes("tess/public/tid/") if (m := re.search(r"/s(\d{4})/$", p)) and int(m.group(1)) < 200)
    t16 = f"{tic:016d}"
    sub = "/".join([t16[0:4], t16[4:8], t16[8:12], t16[12:16]]) + "/"
    out = []
    for sc in _sectors:
        if sc == this_sector:
            continue
        keys = sky.list_keys(f"tess/public/tid/s{sc:04d}/{sub}")
        lc = [k for k in keys if k.endswith("-s_lc.fits")]
        if lc:
            out.append((sc, lc[0]))
    return out


def other_sectors_check(sky, tic, sector, P, D, depth_ppm):
    seen = []
    for sc, key in sectors_of(sky, tic, sector)[-OTHER_SECTORS_MAX:]:
        try:
            lc = sky.load(key)
            t, r = sky.flatten(lc["t"], lc["f"])
            d, e = depth_at(t, r, P, D)
            seen.append({"sector": sc, "depth_ppm": round(d * 1e6), "err_ppm": round(e * 1e6)})
        except Exception as ex:  # one bad file never fails the check
            seen.append({"sector": sc, "error": str(ex)[:80]})
    flags = []
    good = [s for s in seen if "depth_ppm" in s]
    want = depth_ppm
    missing = [s for s in good if s["depth_ppm"] < 0.4 * want and want - s["depth_ppm"] > 4 * max(s["err_ppm"], 1)]
    if missing:
        flags.append("not_repeated")
    return {"other_sectors": seen}, flags


def http_text(sky, url):
    return sky.http(url).decode("utf-8", "replace")


def toi_check(sky, tic):
    global _toi
    try:
        if _toi is None:
            rows = csv.DictReader(io.StringIO(http_text(sky, TOI_CSV)))
            _toi = {}
            for row in rows:
                k = row.get("TIC ID") or row.get("TIC")
                if k and k.strip().isdigit():
                    _toi.setdefault(int(k), []).append(f"TOI {row.get('TOI', '?')} ({row.get('TFOPWG Disposition') or 'no disposition'})")
        hit = _toi.get(tic)
        return {"toi": hit or "none"}, (["known_toi"] if hit else [])
    except Exception as ex:
        return {"toi": f"unchecked ({str(ex)[:60]})"}, []


def vizier(sky, params):
    errors = []
    for base in VIZIERS:
        try:
            txt = http_text(sky, base + "?" + urllib.parse.urlencode(params))
            break
        except Exception as ex:
            errors.append(f"{urllib.parse.urlparse(base).hostname}: {str(ex)[:40]}")
    else:
        raise RuntimeError("; ".join(errors))
    lines = [ln for ln in txt.splitlines() if ln and not ln.startswith("#")]
    if len(lines) < 3:
        return []
    head = [h.strip() for h in lines[0].split("\t")]
    return [dict(zip(head, [c.strip() for c in ln.split("\t")])) for ln in lines[2:] if not ln.startswith("-")]


def eb_check(sky, tic):
    try:
        rows = vizier(sky, {"-source": "J/ApJS/258/16", "TIC": str(tic), "-out.max": "5"})
        hit = [r for r in rows if any(v == str(tic) for v in r.values())]
        return {"eb_catalogue": "listed" if hit else "not listed"}, (["known_eclipsing_binary"] if hit else [])
    except Exception as ex:
        return {"eb_catalogue": f"unchecked ({str(ex)[:60]})"}, []


def blend_check(sky, header, depth_ppm):
    """Gaia DR3 stars within two TESS pixels that are bright enough to make the dip themselves."""
    ra, dec = header.get("RA_OBJ"), header.get("DEC_OBJ")
    if ra is None or dec is None:
        return {}, []
    try:
        rows = vizier(sky, {"-source": "I/355/gaiadr3", "-c": f"{ra} {dec}", "-c.rs": str(BLEND_RADIUS_ARCSEC),
                            "-out": "Source,Gmag,_r", "-out.max": "200", "-sort": "Gmag"})
        stars = []
        for r in rows:
            try:
                stars.append((float(r["Gmag"]), float(r.get("_r") or 0)))
            except (KeyError, ValueError):
                pass
        if not stars:
            return {"gaia_neighbours": "none found"}, []
        target = min(stars, key=lambda s: (s[1] > 2.0, s[0]))
        total = sum(10 ** (-0.4 * g) for g, _ in stars)
        could = []
        for g, sep in stars:
            if (g, sep) == target:
                continue
            share = 10 ** (-0.4 * g) / total
            needed = depth_ppm / 1e6 / share
            if needed < 0.5:   # a neighbour eclipsing by half its light or less could make this dip
                could.append({"gmag": round(g, 2), "sep_arcsec": round(sep, 1), "needed_eclipse_pct": round(needed * 100, 1)})
        return {"gaia_neighbours": len(stars) - 1, "neighbours_that_could_make_it": could[:5]}, []
    except Exception as ex:
        return {"gaia_neighbours": f"unchecked ({str(ex)[:60]})"}, []


STAR_DEPENDENT = {"orbit_too_close", "too_big_for_planet"}

WORDS = {
    "orbit_too_close": "the orbit would sit at the star's surface",
    "too_big_for_planet": "the body would be too big for a planet",
    "v_shaped": "V-shaped like a grazing pair of stars",
    "centroid_shift": "the light centre moves during the dip, so it is on a neighbour",
    "not_repeated": "the dip does not come back in other sectors",
    "known_toi": "already a TESS Object of Interest",
    "known_eclipsing_binary": "listed as an eclipsing binary",
    "noise_can_make_it": "shuffled noise made a dip this strong too often in 1,000 trials",
    "star_varies": "the star itself rises and falls like a wave, and the dip's period is a whole multiple of that wave",
}


def vet(sky, tic, sector, res, lc, t, r):
    """All the checks on one signal. Returns (notes, flags)."""
    P, T0, D, depth = res["period_days"], res["t0_btjd"], res["duration_hours"] / 24, res["depth_ppm"]
    notes, flags = {}, []
    for fn in (lambda: star_check(lc["header"], P, D, depth), lambda: shape_check(t, r, P, T0, D),
               lambda: variability_check(lc["t"], lc["f"], P, T0, D, depth),
               lambda: centroid_check(lc["t"], lc["c1"], lc["c2"], P, T0, D),
               lambda: other_sectors_check(sky, tic, sector, P, D, depth),
               lambda: toi_check(sky, tic), lambda: eb_check(sky, tic), lambda: blend_check(sky, lc["header"], depth)):
        try:
            n, f = fn()
        except Exception as ex:
            n, f = {"error": str(ex)[:80]}, []
        notes.update(n)
        flags += f
    # The orbit and size checks use the target star's size. If a neighbour inside the pixel is bright enough to
    # make the dip, those two checks say nothing about it, so the signal stays open instead of being ruled out.
    could = notes.get("neighbours_that_could_make_it") or []
    if could and flags and set(flags) <= STAR_DEPENDENT:
        notes["maybe_on_neighbour"] = sorted(flags)
        flags = []
    return notes, flags


def summary(notes, flags):
    """One plain line for people: what was checked and what it showed."""
    parts = []
    if "a_over_r" in notes:
        parts.append(f"orbit {notes['a_over_r']} star radii out, body {notes['body_radius_earth']} Earth radii")
    if "wave_period_days" in notes:
        parts.append(f"star's own wave every {notes['wave_period_days']} d, {notes['wave_amplitude_ppm']} ppm high (power {notes['wave_power']}); dip period {notes['dip_over_wave_period']}x that")
    if "centroid_shift_arcsec" in notes:
        parts.append(f"light centre moved {notes['centroid_shift_arcsec']} arcsec (error {notes['centroid_err_arcsec']})")
    seen = [s for s in notes.get("other_sectors", []) if "depth_ppm" in s]
    if seen:
        parts.append("other sectors: " + ", ".join(f"s{s['sector']} {s['depth_ppm']} ppm" for s in seen))
    elif "other_sectors" in notes:
        parts.append("no other sectors with 2-minute data")
    plain = lambda v: "not reached" if not isinstance(v, str) or v.startswith("unchecked") else v
    toi = notes.get("toi")
    parts.append(f"TOI list: {'listed' if isinstance(toi, list) else plain(toi)}")
    parts.append(f"eclipsing binary catalogue: {plain(notes.get('eb_catalogue'))}")
    nb = notes.get("neighbours_that_could_make_it")
    if nb is not None:
        parts.append(f"Gaia: {len(nb)} neighbour(s) within 42 arcsec bright enough to make the dip"
                     + "".join(f"{' (' if i == 0 else ', '}magnitude {x['gmag']} at {x['sep_arcsec']} arcsec, needing a {x['needed_eclipse_pct']}% eclipse"
                               for i, x in enumerate(nb[:3])) + (")" if nb else ""))
    elif "gaia_neighbours" in notes:
        parts.append(f"Gaia: {plain(notes['gaia_neighbours'])}")
    if flags:
        head = "Ruled out: " + "; ".join(WORDS.get(f, f) for f in flags) + ". "
    elif notes.get("maybe_on_neighbour"):
        head = ("Not a planet if it is on this star (" + "; ".join(WORDS.get(f, f) for f in notes["maybe_on_neighbour"])
                + "), but a nearby star is bright enough to make the dip, so it stays open: which star is it on? ")
    else:
        head = "Passed every automatic check. "
    return re.sub(r"[<>]", "", head + "Checked: " + "; ".join(parts) + ".")[:900]
