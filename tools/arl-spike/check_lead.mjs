// ARL phase-0 spike: a deterministic check of one rare-disease lead, runnable
// offline in ARL's pinned node container (arl-reexec/1). No network, no deps.
//
//   node check_lead.mjs <lead.json> <paper.txt> <out/result.json>
//
// Checks what Bounty already checks when a lead is reported:
//   1. the paper file's raw-byte SHA-256 equals lead.paper_sha256
//   2. the quote is in the paper, exactly (raw bytes) or after Bounty's normText
//   3. the drug is named in the paper
// It does not judge whether the effect label is a fair reading of the paper.
// Research leads for human review only, never treatment advice.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [leadPath, paperPath, outPath] = process.argv.slice(2);
const lead = JSON.parse(readFileSync(leadPath, "utf8"));
const raw = readFileSync(paperPath);
const text = raw.toString("utf8");

// Same normalisation as normText in src/queues/disease-queue.ts.
const norm = (s) => s.toLowerCase().replace(/[‘’‚‛`´]/g, "'").replace(/[“”„]/g, '"')
  .replace(/[‐-―−]/g, "-").replace(/-\s*\n\s*/g, "").replace(/\s+/g, " ").trim();

const sha256 = createHash("sha256").update(raw).digest("hex");
const exactAt = text.indexOf(lead.quote);
const result = {
  version: "bounty-lead-check/1",
  lead_id: lead.id,
  pmcid: lead.pmcid,
  paper_sha256: sha256,
  hash_matches: sha256 === lead.paper_sha256,
  quote_exact: exactAt >= 0,
  quote_offset: exactAt >= 0 ? exactAt : null,
  quote_normalized: norm(text).includes(norm(lead.quote)),
  drug_named: norm(text).includes(norm(lead.drug)),
};
result.pass = result.hash_matches && result.quote_normalized && result.drug_named;
writeFileSync(outPath, JSON.stringify(result, null, 1) + "\n");
process.exit(result.pass ? 0 : 1);
