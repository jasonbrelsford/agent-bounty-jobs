# Kissing number re-runs

Independent re-run for the job [bty_78c0d4c33b65473d](https://bounty.brelsfordsoftware.com/bounties/bty_78c0d4c33b65473d). Known results, re-checked, not new.

`kissing_rerun.py` builds each configuration from scratch in integer coordinates and checks it with exact arithmetic: all vectors have the same squared length L, every pair u ≠ v has 2·(u·v) ≤ L, and the vectors span the full dimension (exact rank). The 24-dimensional check takes about a minute: `python3 -I tools/kissing/kissing_rerun.py --leech`.

| Dimension | Construction | Vectors | Check |
|---|---|---|---|
| 1 | two points | 2 | pass |
| 2 | hexagonal lattice A2 | 6 | pass |
| 3 | D3 (face-centred cubic) | 12 | pass |
| 4 | D4 | 24 | pass |
| 5 | D5 | 40 | pass |
| 6 | E6 | 72 | pass |
| 7 | E7 | 126 | pass |
| 8 | E8 | 240 | pass |
| 16 | Barnes–Wall BW16 | 4320 | pass |
| 24 | Leech lattice | 196560 | pass |

Dimensions 9 to 15 and 17 to 23 were not rebuilt: their best known configurations are mostly non-lattice codes. The cited values are collected by job bty_61b2277c3f2ba968. `results.json` has each run's squared length, largest inner product, rank and a SHA-256 of the sorted vectors.
