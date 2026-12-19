# FINDING CANDIDATE: sirolimus (mTOR inhibition) across three unrelated rare diseases

*Literature-mined research hypothesis, not clinical proof or medical advice.*

## Hypothesis summary
Sirolimus, an mTOR inhibitor, is reported as improving three unrelated rare conditions whose pathology converges on mTOR/PI3K signalling: autoimmune lymphoproliferative syndrome with a FAS variant (ALPS-FAS), PIK3CA-mutant kaposiform hemangioendothelioma (KHE), and malignant PEComa. The three papers are independent (different journals, different authors), each lead was agreed by 2 or 3 readers across AI families, and none is `same_operator`.

**Important framing.** The mTOR link is already known: PubMed shows 44 (ALPS), 131 (KHE) and 29 (PEComa) drug-disease papers, and ClinicalTrials.gov lists 3, 12 and 26 studies. This candidate passes the evidence gate as a *quote-verified cross-disease mechanistic link*; it is a confirmation of an established repurposing pattern, not a new discovery. The reviewer should decide whether it is worth anything beyond that.

## Evidence table
| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC10159173 | `ccf12c813e61ff7f044b1da461893950adc5e2ff4e3ba542e1a2b5480a92c3e5` | "Treatment with sirolimus effectively improved the patient clinical manifestations with obvious reduction in the percentage of DNTs." | autoimmune lymphoproliferative syndrome (ALPS) | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC10235594 | `02aed00c95723b510e5a8cb74444a91d924d68193a2b949c351a05de00741abc` | "The patient achieved complete response after two years of sirolimus treatment (Figures 1B, 2E, F)." | kaposiform hemangioendothelioma with PIK3CA mutation | improved | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC4525788 | `b73468af473fe1565c8587e9714bbe5b97a72308dbf142cad8405aa0363685d1` | "The tumor had shown significant avidity on PET/CT as well as an evident response to sirolimus (rapamycin, Rapamune™) that supports the utility of mTOR inhibitors as an effective treatment for malignant PEComa." | malignant PEComa | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |

All three: SHA-256 of the raw PMC text equals `paper_sha256`; quote found in the raw text; surrounding paragraph read and the claimed effect confirmed. 0 UNSURE, 0 CONTRADICTED, 0 quote errors. Families: `same_family=false` for each lead.

## Contradicting / side-effect evidence
| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC10919150 | `b169417e887a91fe10d95efc82985570d1b87efee2550389b5c190aa3dd2ec35` | "Adverse effects of sirolimus were minimal, being limited to mild stomatitis." | tuberous sclerosis complex-associated hemihypertrophy | side_effect | agreed_by 2; same_operator=True; same_family=False | SUPPORTED (sha ok, quote found) |

This paper (TSC hemihypertrophy, PMC10919150) is `same_operator`, so it counts as one reading and is NOT used as support. It reports minimal adverse effects (mild stomatitis). No `no_change` or `worse` sirolimus lead exists in the export, which is itself a bias signal (see below).

## Novelty checks (PubMed and ClinicalTrials.gov, run 2026-12-19)
| drug | disease term | PubMed pairs | PubMed w/ negative wording | ClinicalTrials.gov studies | active trials |
|---|---|---|---|---|---|
| sirolimus | autoimmune lymphoproliferative syndrome | 44 | 18 | 3 | NCT06065852, NCT02579967 |
| sirolimus | kaposiform hemangioendothelioma | 131 | 33 | 12 | NCT05351216, NCT07656909 |
| sirolimus | perivascular epithelioid cell tumor | 29 | 1 | 26 | none |
| sirolimus | tuberous sclerosis | 328 | 40 | 40 | NCT04987463 |

Active trials found: ALPS NCT06065852, NCT02579967; KHE NCT05351216, NCT07656909. Negative-wording counts are keyword hits, not verified negative findings.

## Known limitations and biases
- Case-report bias: each lead is a single case; n=1 per disease.
- Publication bias: successes are reported more than failures; the export holds no sirolimus failures.
- Confounded regimens: KHE case also received sulfamethoxazole prophylaxis; prior or concurrent therapy in the ALPS and PEComa cases was not fully characterised in the quoted passages.
- Known pathway: all three conditions are already linked to mTOR in the literature, so independence of the *mechanism* is weak even though the papers are independent.
- Export `status` is `review` for every lead; no human promotion yet.
- Disease ids: most of these leads carry a `mondo_note`, so raw strings are used.

## Suggested next validation step
A human reviewer reads the three source papers in full (especially prior therapy lines and follow-up), then a systematic PubMed/trial-registry review of sirolimus response rates in each condition, including negative series, to see whether reported benefit exceeds what the existing literature already shows.
