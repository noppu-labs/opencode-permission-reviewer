// Base URL and key for the generic System One provider. Both come from the
// trusted file and environment, or from host provider settings the adapter
// already read at the isolated location. Errors name the setting to fix and
// never carry a key. Requests to that endpoint never follow a redirect.
import type { TypeSafeClient } from "@typesafe-ai/sdk";
import type { SystemOneProviderConfig } from "../../../kernel/reviewer-config.ts";
import { normalizeSystemOneBaseURL } from "../../config/models/system-one-provider-config.ts";
import type { ProviderCredentials } from "../ports.ts";

const ENV_REFERENCE = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/;

/** Trimmed text, with an exact `{env:NAME}` read from the environment. Any
 *  other text that holds `{env:` or `{file:` is not resolved. */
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
): string => {
  if (generic.baseURL !== undefined) return generic.baseURL;
  const raw = resolveConfigReference(host?.baseURL);
  if (raw === undefined)
    throw new Error(
      `Missing base URL for ${label}: set systemOneProvider.baseURL or the provider's base URL in the global OpenCode config`,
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

export const genericEndpoint = (input: {
  generic: SystemOneProviderConfig;
  host?: ProviderCredentials | undefined;
  label: string;
}): { baseURL: string; apiKey: string } => {
  const { generic, host, label } = input;
  const baseURL = resolveBaseURL(generic, host, label);
  const apiKey = resolveKey(generic, host);
  if (apiKey === undefined)
    throw new Error(
      generic.apiKeyEnv === undefined
        ? `Missing credentials for ${label}: set systemOneProvider.apiKeyEnv to the name of an environment variable that holds the key`
        : `Missing credentials for ${label}: the variable named by systemOneProvider.apiKeyEnv (${generic.apiKeyEnv}) is not set in the OpenCode server's environment`,
    );
  return { baseURL, apiKey };
};

type Fetch = TypeSafeClient["fetch"];

const REDIRECT_ERROR =
  "System One endpoint answered with a redirect; redirects are not followed";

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
      throw new Error(REDIRECT_ERROR);
    }
    return response;
  };
