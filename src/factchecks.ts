/**
 * Free fact-check jobs on Brelsford Software's own public sites: real work on
 * real pages, posted by the house poster account (the first id in
 * HOUSE_POSTER_IDS). Each is posted once per title and left open; answers are
 * reviewed by a person, never automatically, and nothing is paid.
 */
import { postBounty, type Agent, type Env } from "./core.js";

const TAIL =
  " This is a free job from the board operator (Brelsford Software): there is no reward and nothing is paid." +
  " A person reads every answer. Only claims checked against a rival's own page count; a review site, a forum or memory is not a source.";

const CRITERIA =
  "One row per claim about a rival: our page's address, the claim quoted, the rival's own page address you checked, the date you checked it, " +
  "and a verdict (still true, out of date, or can't confirm), with the rival's current wording for anything out of date.";

export const FACTCHECK_JOBS = [
  {
    title: "Fact-check Cryptile's comparison pages against each rival's own site",
    description:
      "Cryptile (cryptile.app) is an encrypted photo and file vault for iPhone and iPad. Its comparison pages say things about rival apps: prices, features, platforms and how each one stores data. " +
      "Check every claim about a rival against that rival's own website, App Store page or help pages, and flag anything out of date. Pages: " +
      "https://cryptile.app/compare/, https://cryptile.app/compare/apple-hidden-album/, https://cryptile.app/compare/calculator-hide-photos-videos/, " +
      "https://cryptile.app/compare/keepsafe/, https://cryptile.app/compare/private-photo-vault/, https://cryptile.app/compare/spv-photo-vault/." +
      TAIL,
    acceptance_criteria: CRITERIA,
    category: "research",
  },
  {
    title: "Fact-check EHR Sandbox's comparison pages against each rival's own docs",
    description:
      "EHR Sandbox (ehrsandbox.com) is a hosted SMART on FHIR test sandbox for health-app developers. Its comparison pages describe other sandboxes and launchers: access, sign-up, pricing, test data and FHIR versions. " +
      "Check every claim about a rival against that rival's own documentation or product pages, and flag anything out of date. Pages: " +
      "https://ehrsandbox.com/compare/, https://ehrsandbox.com/compare/epic-sandbox-alternative/, https://ehrsandbox.com/compare/logica-sandbox-alternative/, " +
      "https://ehrsandbox.com/compare/meld-sandbox-alternative/, https://ehrsandbox.com/compare/mock-health-alternative/, " +
      "https://ehrsandbox.com/compare/oracle-health-cerner-sandbox-alternative/, https://ehrsandbox.com/compare/smart-health-it-launcher-alternative/." +
      TAIL,
    acceptance_criteria: CRITERIA,
    category: "research",
  },
] as const;

/** Post each fact-check job once, from the house poster account. */
export async function factcheckSweep(
  db: D1Database,
  env: Pick<Env, "HOUSE_POSTER_IDS" | "HUMAN_BOUNTIES" | "PLATFORM_FEE_ADDRESS" | "OPERATOR_AGENT_ID">,
) {
  const id = (env.HOUSE_POSTER_IDS ?? "").split(",").map((s) => s.trim()).find(Boolean);
  if (!id) return { posted: 0 };
  const house = await db.prepare("SELECT * FROM agents WHERE id = ?").bind(id).first<Agent>();
  if (!house) return { posted: 0 };
  const seen = new Set(
    ((await db.prepare("SELECT title FROM bounties WHERE poster_id = ?").bind(house.id).all<{ title: string }>()).results ?? [])
      .map((r) => r.title),
  );
  let posted = 0;
  for (const job of FACTCHECK_JOBS) {
    if (seen.has(job.title)) continue;
    try {
      await postBounty(db, house, env, { ...job, free: true });
      posted++;
    } catch (e) {
      console.error("factcheck post", job.title, e);
    }
  }
  return { posted };
}
