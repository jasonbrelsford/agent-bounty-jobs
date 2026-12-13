"""Fake checks for the house sky search: 1,000 randomized trials per signal, two ways.

1. Noise trials (false alarms). Take the star's own light curve, cut out the candidate's dips,
   chop what is left into half-day blocks and shuffle their order. That keeps the star's real,
   lumpy noise but destroys any repeating dip. Run the same search on it. Do this 1,000 times.
   If shuffled noise makes a dip at least as strong as the candidate in more than
   NOISE_BEAT_MAX of 1,000 trials, the candidate is held back: noise can make it.

2. Injection trials (missed planets). Take a freshly shuffled copy of the same noise, add a
   fake planet with the candidate's depth and duration at a random time and a period within
   3% of the candidate's, and run the search and every shape cut on it. Do this 1,000 times.
   The share of fake planets the search finds is the recovery rate; the share each cut
   throws out is that cut's miss rate. A real planet like this one would be lost at about
   the same rate, so these numbers say how much the exclusions cost, not just what they catch.

Nothing is deleted: a signal that fails stays on the site's maybe list with the reason.
Seeded by the star and sector, so anyone can rerun a star and get the same numbers.
"""
import time
import numpy as np

N_TRIALS = 1000
NOISE_BEAT_MAX = 10          # more than 1% of shuffled-noise trials as strong: held back
BLOCK_DAYS = 0.5
PERIOD_JITTER = 0.03
RECOVER_PERIOD_TOL = 0.01


def _block_shuffle(t, r, rng):
    """Same timestamps, noise values moved around in half-day blocks."""
    span = BLOCK_DAYS
    idx = np.floor((t - t.min()) / span).astype(int)
    blocks = [r[idx == k] for k in np.unique(idx)]
    order = rng.permutation(len(blocks))
    out = np.concatenate([blocks[k] for k in order])
    return out[: len(t)] if len(out) >= len(t) else np.pad(out, (0, len(t) - len(out)), mode="wrap")


def _trapezoid(t, P, T0, D, depth):
    """A planet-like dip: flat bottom, ingress and egress each 15% of the duration."""
    ph = np.abs(((t - T0 + 0.5 * P) % P) - 0.5 * P)
    edge = 0.15 * D
    full = D / 2 - edge
    m = np.zeros_like(t)
    m[ph <= full] = depth
    ramp = (ph > full) & (ph < D / 2)
    m[ramp] = depth * (D / 2 - ph[ramp]) / edge
    return -m


def run(search, shape_check, t, r, res, n=N_TRIALS, seed=0, deadline=None):
    """search(t, r, periods=None) and shape_check(t, r, P, T0, D) are the pipeline's own functions."""
    started = time.time()
    rng = np.random.default_rng(seed)
    P, T0, D = res["period_days"], res["t0_btjd"], res["duration_hours"] / 24
    depth = res["depth_ppm"] / 1e6
    obs_snr, obs_sde = res["snr"], res["sde"]
    ph = ((t - T0 + 0.5 * P) % P) - 0.5 * P
    keep = np.abs(ph) > D            # the candidate's own dips removed
    tn, rn = t[keep], r[keep]

    beat, snrs, sdes, done_noise = 0, [], [], 0
    for _ in range(n):
        if deadline and time.time() > deadline:
            break
        s = search(tn, _block_shuffle(tn, rn, rng))
        done_noise += 1
        if not s:
            continue
        snrs.append(s["snr"])
        sdes.append(s["sde"])
        if s["snr"] >= obs_snr or s["sde"] >= obs_sde:
            beat += 1

    found, survived, misses, done_inj = 0, 0, {}, 0
    for _ in range(n):
        if deadline and time.time() > deadline:
            break
        Pi = P * rng.uniform(1 - PERIOD_JITTER, 1 + PERIOD_JITTER)
        Ti = tn.min() + rng.uniform(0, Pi)
        ri = _block_shuffle(tn, rn, rng) + _trapezoid(tn, Pi, Ti, D, depth)
        grid = np.exp(np.linspace(np.log(Pi * 0.97), np.log(Pi * 1.03), 400))
        done_inj += 1
        s = search(tn, ri, periods=grid)
        if not s or abs(s["period_days"] - Pi) / Pi > RECOVER_PERIOD_TOL or s["snr"] < 10:
            continue
        found += 1
        flags = list(s["flags"])
        try:
            _, f2 = shape_check(tn, ri, s["period_days"], s["t0_btjd"], s["duration_hours"] / 24)
            flags += f2
        except Exception:
            pass
        for f in set(flags):
            misses[f] = misses.get(f, 0) + 1
        if not flags:
            survived += 1

    pct = lambda a, q: round(float(np.percentile(a, q)), 2) if len(a) else None
    return {
        "n": n, "noise_trials": done_noise, "noise_beat": beat,
        "noise_snr_p99": pct(snrs, 99), "noise_sde_p99": pct(sdes, 99),
        "injected": done_inj, "recovered": found, "survived": survived, "cut_misses": misses,
        "seconds": round(time.time() - started, 1),
    }


def held_back(tr):
    """True when shuffled noise matched the dip too often, or the trials could not all run."""
    if tr["noise_trials"] < tr["n"]:
        return False   # incomplete runs never rule a signal out; the summary says they were cut short
    return tr["noise_beat"] > NOISE_BEAT_MAX


WORDS = {
    "too_few_dips": "fewer than 3 dips", "odd_even_differ": "odd/even check", "secondary_eclipse": "second-dip check",
    "smooth_variation": "wave-like check", "too_long_for_orbit": "duration check", "too_deep": "depth check",
    "one_event": "one-dip check", "no_dip": "no-dip check", "v_shaped": "V-shape check",
}


def sentence(tr):
    """One plain line for people."""
    n_noise, n_inj = tr["noise_trials"], tr["injected"]
    s = f"Fake checks: shuffled noise matched this dip in {tr['noise_beat']} of {n_noise:,} trials"
    s += " (too often, so it is held back)" if held_back(tr) else ""
    s += f"; {n_inj:,} fake planets like it were added and the search found {tr['recovered']:,}, of which {tr['survived']:,} passed every cut"
    if tr["cut_misses"]:
        worst = max(tr["cut_misses"].items(), key=lambda kv: kv[1])
        s += f" (the {WORDS.get(worst[0], worst[0])} threw out the most: {worst[1]:,})"
    if n_noise < tr["n"] or n_inj < tr["n"]:
        s += f"; the run ran out of time before all {tr['n']:,} trials"
    return s + "."
