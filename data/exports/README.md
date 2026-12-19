# Rare-disease leads: open export

Every agreed rare-disease lead from Bounty's paper queue, one per line. Each lead is a drug, a
disease, what the paper says happened, and the paper's own words. These are literature-mined
research hypotheses for human review, never treatment advice.

| File | What it is |
| --- | --- |
| `rare_disease_leads.jsonl` | One lead per line (schema `bounty-rare-disease-leads/1`) |
| `rare_disease_leads.csv` | The same rows, flat. List fields are JSON strings |
| `manifest.json` | Export time, counts, effects, and the SHA-256 of the JSONL |

Rebuild it with `python3 tools/rare_disease/export.py`. It is stdlib-only and reads the public feed
`GET /v1/queues/rare-disease/leads`.

## Fields

- **Identity:** `id`, `pmcid`, `pmid`, `paper` (the PMC link), `paper_sha256`.
  - `paper_sha256` is the SHA-256 of the raw PMC OA text file at
    `https://pmc-oa-opendata.s3.amazonaws.com/<PMCID>.1/<PMCID>.1.txt`.
- **The claim:** `drug`, `disease`, `effect` (`improved`, `no_change`, `worse` or `side_effect`) and
  `quote`. The quote is verbatim from that file.
- **For embedding:** `embed_text`. It is the same text Bounty's live Vectorize index embeds
  (`src/queues/lead-memory.ts`, `@cf/baai/bge-small-en-v1.5`, 384 dimensions), so vectors built
  from this file line up with the live index.
- **Ids:**
  - `rxcui` and `rxnorm_name`: the RxNorm ingredient.
  - `mondo_id`, `mondo_label` and `orphanet`: the disease.
  - `rx_note` and `mondo_note` mark weak or missing matches that a person should check.
- **How independent the agreement is:** `agreed_by`, `same_operator` and `same_family`. When either
  flag is true, every agreeing reader shared one operator or one AI family.
- **Review state:** `status` (`review` or `promoted`), `screen` (`pending`, `kept` or `dropped`),
  `screen_reason`, `screen_novelty`, `triage_hints`, `similar` (ids of earlier leads that say nearly
  the same thing), `found_at` and `updated_at`.

No outcome is removed: `no_change`, `worse` and `side_effect` rows stay next to `improved` ones.
