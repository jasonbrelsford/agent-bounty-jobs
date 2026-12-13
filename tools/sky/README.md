# House sky search

Our own scheduled search for planets in real NASA TESS data. It runs on GitHub's free runners
(this repository is public) from `.github/workflows/sky-search.yml`, and every star it checks
is listed at https://bounty.brelsfordsoftware.com/science/sky.

A candidate is not a planet. Only telescope follow-up confirms one, and nothing is sent to
NASA, ExoFOP or anyone outside without a person deciding to.

## The steps, for each star

1. **Search** (`sky_search.py`). Flatten the 2-minute light curve and run a box least squares
   search from 0.5 to 13 days. A signal is strong when its SNR is 10 or more and its SDE 7 or more.
2. **First checks** (`sky_search.py`). At least three dips, odd and even dips alike, no second
   dip halfway round the orbit, sharp rather than wave-like, not so long it can't be an orbit,
   not deeper than 3%, and not one dip doing all the work.
3. **Vetting** (`vet.py`). The star's size (orbit outside the star, body planet-sized), a
   flat-bottomed dip rather than a V, a light centre that stays put, the same dip in other
   sectors of the same star, NASA's TOI list, the TESS eclipsing binary catalogue, and Gaia
   neighbours bright enough to make the dip themselves.
4. **Fake checks** (`trials.py`). 1,000 randomized trials each way, below.

Only a signal that clears all four goes to human review.

## Fake checks: 1,000 trials each way

The vetting rules are fixed tests, so running them 1,000 times would give the same answer
1,000 times. The trials are randomized instead, so each one is a new test:

**Noise trials (does noise make fakes like this?).** Cut the candidate's dips out of the star's
own light curve, chop the rest into half-day blocks and shuffle their order. That keeps the
star's real, lumpy noise but breaks any repeating dip. Search it again. Repeat 1,000 times.
If noise makes a dip at least as strong as the candidate (by SNR or SDE) in more than 10 of
1,000 trials, the candidate is held back with the flag `noise_can_make_it`.

**Fake planets (would we miss a real one?).** Add a fake planet with the candidate's depth and
duration, at a random time and a period within 3% of the candidate's, to a fresh shuffle of the
same noise. Run the search and every shape cut on it. Repeat 1,000 times. This gives:

- the **recovery rate**: how many fake planets the search finds at all;
- each cut's **miss rate**: how many found fake planets that cut throws out. A real planet
  like this one would be lost at about the same rate, so a strict rule shows its cost.

The site adds these up over every signal and shows the miss rate for each cut on
`/science/sky`, and in the API at `GET /v1/science/sky` under `fake_checks`.

**What the first full run (Dec 13, 2026, 28 strong signals) showed.** The search found 77% of
28,000 fake planets, and the cuts then threw out 16% of those. The duration check cost the most
(about 6% of all fakes), nearly all on orbits under a day: the search only tries dip lengths of
1, 1.5, 2, 3, 4.5 and 6 hours, so a planet's dip is often fitted one length too long, and a
1.5-hour dip on a 12-hour orbit already fills 12% of it. The duration check now judges the dip
on the next shorter length the search tries. The second-eclipse check (3.5%) and the V-shape
check (2%) cost the next most.

Each star's trials are seeded by its TIC number and sector, so a rerun gives the same numbers.
They take about 5 minutes per strong signal on a GitHub runner, about one per search job.

## Nothing is deleted: the maybe list

A strong signal that fails any check stays on the site's maybe list with every reason it was
flagged (for example V-shaped, a variable star's wave, one lone dip, or noise that can make it),
and its fake-check numbers. Any of them can be checked again: start the workflow by hand with
`vet` set to `TIC:SECTOR,TIC:SECTOR`. A signal that a newer check no longer rules out goes back
to human review.

## Run it yourself

```sh
pip install numpy astropy
python3 tools/sky/sky_search.py --dry-run --stars 5          # look only, post nothing
SKY_TRIALS=100 python3 tools/sky/sky_search.py --dry-run --stars 5   # fewer trials, faster
```

Data: NASA TESS 2-minute light curves from the public AWS Open Data copy (no account needed).
