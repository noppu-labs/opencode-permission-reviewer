// The trusted `systemOneProvider` setting: shape, base-URL rule and warnings.
// Reads no environment variable: `apiKeyEnv` is a name, never resolved here.
import type { SystemOneProviderConfig } from "../../../kernel/reviewer-config.ts";
import { isRecord } from "../../../utils/is-record.ts";
import { quotedTrustedName } from "./setting-name.ts";
import { SYSTEM_ONE_PROVIDERS } from "./system-one-providers.ts";

export const SYSTEM_ONE_PROVIDER_KEYS = [
  "providerID",
  "modelIDs",
  "baseURL",
  "apiKeyEnv",
  "allowInsecureHTTP",
] as const;

const PROVIDER_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_ENV_NAME_LENGTH = 128;
// `URL` keeps the brackets in an IPv6 hostname.
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
]);

/** Origin plus path, or undefined when the URL is refused. */
export const normalizeSystemOneBaseURL = (
  raw: string,
  allowInsecureHTTP = false,
): string | undefined => {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return;
  if (url.username !== "" || url.password !== "") return;
  // `search` and `hash` are empty for a bare `?` or `#`, so check the text too.
  if (url.search !== "" || url.hash !== "" || /[?#]/.test(raw)) return;
  if (
    url.protocol === "http:" &&
    !allowInsecureHTTP &&
    !LOOPBACK_HOSTS.has(url.hostname)
  )
    return;
  const path = url.pathname
    .replace(/\/+$/, "")
    .replace(/\/v1(?:\/systemone)?$/, "")
    .replace(/\/+$/, "");
  return `${url.origin}${path}`;
};

const modelIDsIssue = (modelIDs: unknown): string | undefined =>
  modelIDs === undefined ||
  (Array.isArray(modelIDs) &&
    modelIDs.length > 0 &&
    modelIDs.every(
      (id) => typeof id === "string" && id !== "" && id.trim() === id,
    ))
    ? undefined
    : "systemOneProvider.modelIDs must be a non-empty array of non-empty strings without surrounding spaces";

const baseURLIssue = (
  baseURL: unknown,
  allowInsecureHTTP: boolean,
): string | undefined =>
  baseURL === undefined ||
  (typeof baseURL === "string" &&
    normalizeSystemOneBaseURL(baseURL, allowInsecureHTTP) !== undefined)
    ? undefined
    : "systemOneProvider.baseURL must be an https URL, or an http URL to localhost or with allowInsecureHTTP, without credentials, query or fragment";

/** Never echoes the value: a key pasted in place of a name must not be shown. */
const apiKeyEnvIssue = (apiKeyEnv: unknown): string | undefined => {
  if (apiKeyEnv === undefined) return;
  if (
    typeof apiKeyEnv !== "string" ||
    apiKeyEnv.length > MAX_ENV_NAME_LENGTH ||
    !ENV_NAME.test(apiKeyEnv)
  )
    return `systemOneProvider.apiKeyEnv must be the name of an environment variable, at most ${MAX_ENV_NAME_LENGTH} characters`;
  if (
    Object.values(SYSTEM_ONE_PROVIDERS).some((provider) =>
      provider.keyShape?.pattern.test(apiKeyEnv),
    )
  )
    return "systemOneProvider.apiKeyEnv looks like an API key, not the name of an environment variable";
};

export const systemOneProviderIssue = (value: unknown): string | undefined => {
  if (!isRecord(value)) return "systemOneProvider must be an object";
  for (const key of Object.keys(value))
    if (!(SYSTEM_ONE_PROVIDER_KEYS as readonly string[]).includes(key))
      return `systemOneProvider has an unknown key ${quotedTrustedName(key)}`;
  const { providerID, apiKeyEnv, allowInsecureHTTP } = value;
  if (typeof providerID !== "string" || !PROVIDER_ID.test(providerID))
    return "systemOneProvider.providerID must be a string of letters, digits, '.', '_' and '-', not starting with '.'";
  if (allowInsecureHTTP !== undefined && typeof allowInsecureHTTP !== "boolean")
    return "systemOneProvider.allowInsecureHTTP must be a boolean";
  const keyEnvIssue = apiKeyEnvIssue(apiKeyEnv);
  if (keyEnvIssue !== undefined) return keyEnvIssue;
  return (
    modelIDsIssue(value.modelIDs) ??
    baseURLIssue(value.baseURL, allowInsecureHTTP === true)
  );
};

/** The normalized provider, or undefined when the value is absent or invalid. */
export const resolveSystemOneProvider = (
  value: unknown,
): SystemOneProviderConfig | undefined => {
  if (systemOneProviderIssue(value) !== undefined || !isRecord(value)) return;
  const allowInsecureHTTP = value.allowInsecureHTTP === true;
  const provider: SystemOneProviderConfig = {
    providerID: value.providerID as string,
  };
  if (value.modelIDs !== undefined)
    provider.modelIDs = [...new Set(value.modelIDs as string[])];
  if (value.baseURL !== undefined) {
    const baseURL = normalizeSystemOneBaseURL(
      value.baseURL as string,
      allowInsecureHTTP,
    );
    if (baseURL !== undefined) provider.baseURL = baseURL;
  }
  if (value.apiKeyEnv !== undefined)
    provider.apiKeyEnv = value.apiKeyEnv as string;
  if (allowInsecureHTTP) provider.allowInsecureHTTP = true;
  return provider;
};

const builtInKeyOwners = (): Map<string, string[]> => {
  const owners = new Map<string, string[]>();
  for (const [name, provider] of Object.entries(SYSTEM_ONE_PROVIDERS))
    if (provider.keyEnv !== undefined)
      owners.set(provider.keyEnv, [
        ...(owners.get(provider.keyEnv) ?? []),
        name,
      ]);
  return owners;
};

export const systemOneProviderWarnings = (
  provider: SystemOneProviderConfig,
): string[] => {
  const warnings: string[] = [];
  if (provider.modelIDs === undefined)
    warnings.push(
      `systemOneProvider has no modelIDs: every model on provider "${provider.providerID}" is treated as a System One decision model`,
    );
  const owners =
    provider.apiKeyEnv === undefined
      ? undefined
      : builtInKeyOwners().get(provider.apiKeyEnv);
  if (owners !== undefined) {
    const names = owners.map((name) => `"${name}"`).join(" and ");
    const noun = owners.length === 1 ? "provider" : "providers";
    warnings.push(
      `systemOneProvider.apiKeyEnv is ${provider.apiKeyEnv}, the key of the built-in ${names} ${noun}; it will be sent to provider "${provider.providerID}"`,
    );
  }
  return warnings;
};
