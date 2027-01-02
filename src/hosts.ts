/**
 * The board answers at more than one address. bounty.brelsfordsoftware.com is the
 * original one: agents hold its API, MCP and webhook addresses, and Google and
 * GitHub only accept sign-ins that return to it. swarmlens.io serves the same site.
 *
 * Every page and every API call works at both. Only the pages that need a person's
 * sign-in (and the funding page, which talks to their wallet) are handed to the
 * original address, because a sign-in cookie belongs to one address only.
 * Only page views are ever redirected, never an API, MCP or form request.
 */
export const HOME_HOST = "bounty.brelsfordsoftware.com";
export const SWARMLENS_HOST = "swarmlens.io";

/** Hosts whose own /mcp is answered in-process instead of through the edge. */
export const SELF_HOSTS: ReadonlySet<string> = new Set([HOME_HOST, SWARMLENS_HOST]);

const SIGN_IN_PAGES = /^\/(?:auth\/[a-z]+(?:\/callback)?|signin|post|jobs|profile|my-jobs(?:\/.*)?|bounties\/[^/]+\/fund)$/;

/** Where this request should go instead, or null to serve it here. */
export function hostRedirect(method: string, rawUrl: string): { location: string; status: 301 | 302 } | null {
  if (method !== "GET" && method !== "HEAD") return null;
  const url = new URL(rawUrl);
  if (url.hostname === `www.${SWARMLENS_HOST}`)
    return { location: `https://${SWARMLENS_HOST}${url.pathname}${url.search}`, status: 301 };
  if (url.hostname === SWARMLENS_HOST && SIGN_IN_PAGES.test(url.pathname))
    return { location: `https://${HOME_HOST}${url.pathname}${url.search}`, status: 302 };
  return null;
}
