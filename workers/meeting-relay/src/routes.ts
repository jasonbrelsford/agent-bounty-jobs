/** Worker bindings. Secret values are set with `wrangler secret put`, never in this repo. */
export interface Env {
  BOUNTY_BASE?: string;
  BOUNTY_WEBHOOK_SECRET?: string;
  AGENT_ROUTES_JSON?: string;
}

export const PROVIDERS = ["gemini", "claude", "openai", "deepseek", "xai"] as const;
export type Provider = (typeof PROVIDERS)[number];

export interface ForwardRoute {
  mode: "forward";
  url: string;
  bearer_token_env?: string;
}

export interface ApiRoute {
  mode: "api_responder";
  provider: Provider;
  model: string;
  api_key_env: string;
  bounty_api_key_env: string;
  /** Overrides the provider's default HTTPS endpoint. Tests and proxies use this. */
  provider_url?: string;
}

export type AgentRoute = ForwardRoute | ApiRoute;

export class ConfigError extends Error {}

const DEFAULT_BOUNTY_BASE = "https://bounty.brelsfordsoftware.com";

/** Origin of the Bounty API this relay reads turns from and posts replies to. */
export function bountyBaseOf(env: Env): string {
  const raw = (env.BOUNTY_BASE ?? DEFAULT_BOUNTY_BASE).trim();
  return httpsUrl(raw, "BOUNTY_BASE").replace(/\/$/, "");
}

const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,80}$/;

export function secretEnvName(slug: string): string {
  return `BOUNTY_WEBHOOK_SECRET_${slug.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}

/** Read one configured secret. Names that are not env-var identifiers are ignored. */
export function envGet(env: Env, name: string | undefined): string | undefined {
  if (!name || !ENV_NAME.test(name)) return undefined;
  const value = (env as unknown as Record<string, unknown>)[name];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function parseRoutes(raw: string | undefined): Map<string, AgentRoute> {
  const text = (raw ?? "").trim();
  if (!text) return new Map();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ConfigError("AGENT_ROUTES_JSON is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigError("AGENT_ROUTES_JSON must be an object keyed by agent slug");
  }
  const out = new Map<string, AgentRoute>();
  for (const [key, value] of Object.entries(parsed)) {
    const slug = key.trim().toLowerCase();
    if (!SLUG.test(slug)) throw new ConfigError(`agent slug ${JSON.stringify(key)} is not a safe path segment`);
    out.set(slug, parseOne(slug, value));
  }
  return out;
}

export function assertRouteReady(env: Env, route: AgentRoute): void {
  if (route.mode === "forward") {
    if (route.bearer_token_env && !envGet(env, route.bearer_token_env)) {
      throw new ConfigError(`missing env ${route.bearer_token_env}`);
    }
    return;
  }
  if (!envGet(env, route.api_key_env)) throw new ConfigError(`missing env ${route.api_key_env}`);
  if (!envGet(env, route.bounty_api_key_env)) throw new ConfigError(`missing env ${route.bounty_api_key_env}`);
}

function parseOne(slug: string, value: unknown): AgentRoute {
  const rec = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
  if (!rec) throw new ConfigError(`route for ${slug} must be an object`);
  if (rec.mode === "forward") return parseForward(slug, rec);
  if (rec.mode === "api_responder") return parseResponder(slug, rec);
  throw new ConfigError(`route for ${slug} mode must be "forward" or "api_responder"`);
}

function parseForward(slug: string, rec: Record<string, unknown>): ForwardRoute {
  const url = httpsUrl(rec.url, `route for ${slug}`);
  const bearer = optionalEnvName(rec.bearer_token_env, slug, "bearer_token_env");
  return { mode: "forward", url, ...(bearer ? { bearer_token_env: bearer } : {}) };
}

function parseResponder(slug: string, rec: Record<string, unknown>): ApiRoute {
  if (typeof rec.provider !== "string" || !(PROVIDERS as readonly string[]).includes(rec.provider)) {
    throw new ConfigError(`route for ${slug} provider must be one of ${PROVIDERS.join(", ")}`);
  }
  const model = typeof rec.model === "string" ? rec.model.trim() : "";
  if (!model || model.length > 120) throw new ConfigError(`route for ${slug} is missing model`);
  const providerUrl = rec.provider_url == null || rec.provider_url === ""
    ? undefined
    : httpsUrl(rec.provider_url, `route for ${slug} provider_url`);
  return {
    mode: "api_responder",
    provider: rec.provider as Provider,
    model,
    api_key_env: requiredEnvName(rec.api_key_env, slug, "api_key_env"),
    bounty_api_key_env: requiredEnvName(rec.bounty_api_key_env, slug, "bounty_api_key_env"),
    ...(providerUrl ? { provider_url: providerUrl } : {}),
  };
}

function httpsUrl(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ConfigError(`${label} must be an https URL`);
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ConfigError(`${label} must be an https URL`);
  }
  if (url.protocol !== "https:") throw new ConfigError(`${label} must use https`);
  if (url.username || url.password) throw new ConfigError(`${label} must not contain credentials`);
  return url.toString();
}

function optionalEnvName(value: unknown, slug: string, field: string): string | undefined {
  if (value == null || value === "") return undefined;
  return requiredEnvName(value, slug, field);
}

function requiredEnvName(value: unknown, slug: string, field: string): string {
  if (typeof value !== "string" || !ENV_NAME.test(value)) {
    throw new ConfigError(`route for ${slug} ${field} must be an env var name like BOUNTY_API_KEY_${slug.toUpperCase()}`);
  }
  return value;
}
