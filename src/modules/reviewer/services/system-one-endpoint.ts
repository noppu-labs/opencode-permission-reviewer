// Base URL and key for the generic System One provider, from the trusted config
// and environment or from host provider settings. Errors name the setting to
// fix and never carry a key. Also the fetch wrappers for System One requests.
import type { TypeSafeClient } from "@typesafe-ai/sdk";
import packageInfo from "../../../../package.json";
import type { SystemOneProviderConfig } from "../../../kernel/reviewer-config.ts";
import { openRouterHeaders } from "../../config/models/openrouter-attribution.ts";
import { normalizeSystemOneBaseURL } from "../../config/models/system-one-provider-config.ts";
import { shownKeyVariable } from "../../config/services/provider-loosening.ts";
import type { ProviderCredentials } from "../ports.ts";

const ENV_REFERENCE = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/;

/** Trimmed text; an exact `{env:NAME}` reads the environment. Text with any
 *  other `{env:` or `{file:` counts as absent. */
export const resolveConfigReference = (
  value: string | undefined,
): string | undefined => {
  const text = value?.trim();
  if (text === undefined || text === "") return;
  const name = ENV_REFERENCE.exec(text)?.[1];
  if (name !== undefined) return process.env[name]?.trim() || undefined;
  if (text.includes("{env:") || text.includes("{file:")) return;
  return text;
};

const resolveKey = (
  generic: SystemOneProviderConfig,
  host: ProviderCredentials | undefined,
): string | undefined =>
  generic.apiKeyEnv === undefined
    ? resolveConfigReference(host?.apiKey)
    : process.env[generic.apiKeyEnv]?.trim() || undefined;

const resolveBaseURL = (
  generic: SystemOneProviderConfig,
  host: ProviderCredentials | undefined,
  label: string,
  hostLookup: boolean,
): string => {
  if (generic.baseURL !== undefined) return generic.baseURL;
  const raw = resolveConfigReference(host?.baseURL);
  if (raw === undefined)
    throw new Error(
      hostLookup
        ? `Missing base URL for ${label}: set systemOneProvider.baseURL or the provider's base URL in the global OpenCode config`
        : `Missing base URL for ${label}: set systemOneProvider.baseURL`,
    );
  const normalized = normalizeSystemOneBaseURL(
    raw,
    generic.allowInsecureHTTP === true,
  );
  if (normalized === undefined)
    throw new Error(
      `Invalid base URL for ${label}: use an HTTPS URL without credentials or query, or set systemOneProvider.allowInsecureHTTP for plain HTTP on a trusted host`,
    );
  return normalized;
};

const missingKey = (
  generic: SystemOneProviderConfig,
  label: string,
  hostLookup: boolean,
): string => {
  if (generic.apiKeyEnv !== undefined)
    return `Missing credentials for ${label}: the variable named by systemOneProvider.apiKeyEnv (${shownKeyVariable(generic.apiKeyEnv)}) is not set in the OpenCode server's environment`;
  if (hostLookup)
    return `Missing credentials for ${label}: systemOneProvider "${generic.providerID}" has no API key the reviewer can read; set systemOneProvider.apiKeyEnv, because keys added with /connect may not be visible to plugins`;
  return `Missing credentials for ${label}: set systemOneProvider.apiKeyEnv to the name of an environment variable that holds the key`;
};

export const genericEndpoint = (input: {
  generic: SystemOneProviderConfig;
  host?: ProviderCredentials | undefined;
  label: string;
  /** Whether the host's provider settings were looked up. */
  hostLookup?: boolean;
}): { baseURL: string; apiKey: string } => {
  const { generic, host, label, hostLookup = false } = input;
  const baseURL = resolveBaseURL(generic, host, label, hostLookup);
  const apiKey = resolveKey(generic, host);
  if (apiKey === undefined)
    throw new Error(missingKey(generic, label, hostLookup));
  return { baseURL, apiKey };
};

export type Fetch = TypeSafeClient["fetch"];

const USER_AGENT = `noppu-permission-reviewer/${packageInfo.version}`;

/** Sends the plugin's own user agent and, to OpenRouter, its attribution
 *  headers. The SDK overwrites a `User-Agent` set through its `defaultHeaders`,
 *  so it is replaced on the way out; the request URL decides attribution. */
export const withRequestHeaders =
  (fetchImpl: Fetch | undefined): Fetch =>
  (input: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    headers.set("User-Agent", USER_AGENT);
    for (const [name, value] of Object.entries(openRouterHeaders(input)))
      headers.set(name, value);
    return (fetchImpl ?? globalThis.fetch)(input, { ...init, headers });
  };

const REDIRECT_ERROR =
  "System One endpoint answered with a redirect; redirects are not followed";

export class RedirectNotFollowed extends Error {
  constructor() {
    super(REDIRECT_ERROR);
    this.name = "RedirectNotFollowed";
  }
}

/** Sends with `redirect: "manual"` and fails on a redirect answer, so a
 *  `Location` is never requested. */
export const withoutRedirects =
  (fetchImpl: Fetch | undefined): Fetch =>
  async (input: string, init?: RequestInit): Promise<Response> => {
    const response = await (fetchImpl ?? globalThis.fetch)(input, {
      ...init,
      redirect: "manual",
    });
    if (
      response.type === "opaqueredirect" ||
      (response.status >= 300 && response.status <= 399)
    ) {
      await response.body?.cancel().catch(() => {});
      throw new RedirectNotFollowed();
    }
    return response;
  };
