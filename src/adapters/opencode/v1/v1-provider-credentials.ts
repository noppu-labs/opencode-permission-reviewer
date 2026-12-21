// The V1 host's provider settings for the generic System One provider, read at
// the reviewer's isolated directory only. A repository's own `opencode.json`
// is merged by the host for the directory it is asked about and every ancestor,
// so no other directory is ever queried and there is no fallback.
import type {
  ProviderCredentialResolver,
  ProviderCredentials,
} from "../../../modules/reviewer/ports.ts";
import type { ClientResponse, OpenCodeClientLike } from "../types.ts";

interface Input {
  client: OpenCodeClientLike;
  isolatedDirectory: () => Promise<string | undefined>;
  timeoutMs: number;
}

type Call = (options: unknown) => Promise<ClientResponse<unknown>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const record = (value: unknown): Record<string, unknown> | undefined =>
  isRecord(value) ? value : undefined;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

const fromOptions = (options: unknown, key?: unknown): ProviderCredentials => {
  const bag = record(options);
  const apiKey = text(key) ?? text(bag?.apiKey);
  const baseURL = text(bag?.baseURL);
  return {
    ...(apiKey ? { apiKey } : {}),
    ...(baseURL ? { baseURL } : {}),
  };
};

const fromProviders = (
  data: unknown,
  providerID: string,
): ProviderCredentials => {
  const list = record(data)?.providers;
  if (!Array.isArray(list)) return {};
  for (const entry of list) {
    const provider = record(entry);
    if (provider?.id === providerID)
      return fromOptions(provider.options, provider.key);
  }
  return {};
};

const fromConfig = (data: unknown, providerID: string): ProviderCredentials => {
  const providers = record(record(data)?.provider);
  if (!providers || !Object.hasOwn(providers, providerID)) return {};
  return fromOptions(record(providers[providerID])?.options);
};

/** Runs one host call bounded by the timeout and the caller's signal, even
 *  when the host ignores the signal. */
async function bounded(
  call: Call | undefined,
  directory: string,
  timeoutMs: number,
  outer: AbortSignal,
): Promise<unknown> {
  if (!call) return undefined;
  outer.throwIfAborted();
  const signal = AbortSignal.any([outer, AbortSignal.timeout(timeoutMs)]);
  const aborted = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
  const pending = call({ query: { directory }, signal });
  pending.catch(() => {});
  const response = await Promise.race([pending, aborted]);
  if (response.error !== undefined) throw new Error("host error response");
  return response.data;
}

/** The failure to surface for a host call: key-free, and a timeout reads as
 *  one. A cancelled review keeps its own reason. */
function lookupFailure(
  error: unknown,
  timeoutMs: number,
  outer: AbortSignal,
): unknown {
  if (outer.aborted) return error;
  if (error instanceof Error && error.name === "TimeoutError")
    return new Error(`System One host lookup timed out after ${timeoutMs} ms`);
  const name = error instanceof Error ? error.name : "unknown error";
  return new Error(`System One host lookup failed: ${name}`);
}

/** One bounded host call read into credentials. A host error or timeout is
 *  thrown; an answer without the provider is no credentials. */
async function read(
  call: Call | undefined,
  parse: (data: unknown) => ProviderCredentials,
  directory: string,
  input: Input,
  signal: AbortSignal,
): Promise<ProviderCredentials> {
  try {
    return parse(await bounded(call, directory, input.timeoutMs, signal));
  } catch (error) {
    throw lookupFailure(error, input.timeoutMs, signal);
  }
}

const merge = (
  first: ProviderCredentials,
  second: ProviderCredentials,
): ProviderCredentials => {
  const apiKey = first.apiKey ?? second.apiKey;
  const baseURL = first.baseURL ?? second.baseURL;
  return {
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(baseURL === undefined ? {} : { baseURL }),
  };
};

export function createV1ProviderCredentialResolver(
  input: Input,
): ProviderCredentialResolver {
  return async (
    providerID: string,
    signal: AbortSignal,
  ): Promise<ProviderCredentials | undefined> => {
    const directory = await input.isolatedDirectory();
    if (directory === undefined)
      throw new Error("reviewer isolation unavailable");
    const config = input.client.config;
    if (!config) return undefined;
    let listedFailure: unknown;
    const listed = await read(
      config.providers?.bind(config),
      (data) => fromProviders(data, providerID),
      directory,
      input,
      signal,
    ).catch((error: unknown): ProviderCredentials => {
      listedFailure = error;
      return {};
    });
    const complete =
      listed.apiKey !== undefined && listed.baseURL !== undefined;
    const configured = complete
      ? {}
      : await read(
          config.get?.bind(config),
          (data) => fromConfig(data, providerID),
          directory,
          input,
          signal,
        );
    // The provider list failed and the config could not make up for it.
    if (listedFailure !== undefined && Object.keys(configured).length === 0)
      throw listedFailure;
    const found = merge(listed, configured);
    return Object.keys(found).length === 0 ? undefined : found;
  };
}
