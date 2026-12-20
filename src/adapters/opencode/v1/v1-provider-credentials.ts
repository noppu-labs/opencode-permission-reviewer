// The V1 host's provider settings for the generic System One provider, read at
// the reviewer's isolated directory only. A repository's own `opencode.json`
// is merged by the host for the directory it is asked about and every ancestor,
// so no other directory is ever queried and there is no fallback.
import type { ProviderCredentialResolver } from "../../../modules/reviewer/ports.ts";
import type { ClientResponse, OpenCodeClientLike } from "../types.ts";

interface Input {
  client: OpenCodeClientLike;
  isolatedDirectory: () => Promise<string | undefined>;
  timeoutMs: number;
}

type Call = (options: unknown) => Promise<ClientResponse<unknown>>;

type Credentials = { apiKey?: string; baseURL?: string };

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

const fromOptions = (options: unknown, key?: unknown): Credentials => {
  const bag = record(options);
  const apiKey = text(key) ?? text(bag?.apiKey);
  const baseURL = text(bag?.baseURL);
  return {
    ...(apiKey ? { apiKey } : {}),
    ...(baseURL ? { baseURL } : {}),
  };
};

const fromProviders = (data: unknown, providerID: string): Credentials => {
  const list = record(data)?.providers;
  if (!Array.isArray(list)) return {};
  for (const entry of list) {
    const provider = record(entry);
    if (provider?.id === providerID)
      return fromOptions(provider.options, provider.key);
  }
  return {};
};

const fromConfig = (data: unknown, providerID: string): Credentials => {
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
  return response.data;
}

/** One bounded host call read into credentials; a failure reads as none. */
async function read(
  call: Call | undefined,
  parse: (data: unknown) => Credentials,
  directory: string,
  input: Input,
  signal: AbortSignal,
): Promise<Credentials> {
  try {
    return parse(await bounded(call, directory, input.timeoutMs, signal));
  } catch {
    return {};
  }
}

const merge = (first: Credentials, second: Credentials): Credentials => {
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
  ): Promise<Credentials | undefined> => {
    const directory = await input.isolatedDirectory();
    if (directory === undefined)
      throw new Error("reviewer isolation unavailable");
    const config = input.client.config;
    if (!config) return undefined;
    const listed = await read(
      config.providers?.bind(config),
      (data) => fromProviders(data, providerID),
      directory,
      input,
      signal,
    );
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
    const found = merge(listed, configured);
    return Object.keys(found).length === 0 ? undefined : found;
  };
}
