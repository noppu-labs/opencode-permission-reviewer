// The V2 provider lookup: one request with the host's errors mapped, one retry
// for a provider the host is still loading, and the answer read into
// credentials once it names the location that was asked.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import {
  isLocationNotFoundError,
  isProviderNotFoundError,
} from "@opencode/client";
import type { ProviderCredentials } from "../../../modules/reviewer/ports.ts";
import type { V2HostApi } from "./host-api.ts";
import { withAbort } from "./with-abort.ts";

const RETRY_DELAY_MS = 250;

/** Both spellings of a symlinked temp directory name the same location. */
const canonical = (directory: string): string => {
  try {
    return realpathSync.native(resolve(directory));
  } catch {
    return resolve(directory);
  }
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

type Lookup = Awaited<ReturnType<V2HostApi["provider"]["get"]>>;

/** The isolated location is gone or no longer active: the next review opens
 *  another. */
export class IsolationUnavailableError extends Error {
  constructor() {
    super("reviewer isolation unavailable");
  }
}

const NOT_ACTIVE = "Reviewer isolated location is not active";

/** A name for a host error that cannot carry a key or a response body. */
const errorName = (error: unknown): string => {
  if (typeof error === "object" && error !== null && "_tag" in error)
    return String(error._tag);
  return error instanceof Error ? error.name : "unknown error";
};

/** One request, mapping the host's errors: a missing or inactive location is
 *  isolation unavailable; a missing provider is `undefined`; anything else
 *  fails with a key-free message. A cancelled review keeps its own reason. */
async function getOnce(
  client: V2HostApi,
  providerID: string,
  directory: string,
  signal: AbortSignal,
): Promise<Lookup | undefined> {
  signal.throwIfAborted();
  try {
    return await withAbort(
      client.provider.get({ providerID, location: { directory } }, { signal }),
      signal,
    );
  } catch (error) {
    if (signal.aborted) throw error;
    if (
      isLocationNotFoundError(error) ||
      (error instanceof Error && error.message === NOT_ACTIVE)
    )
      throw new IsolationUnavailableError();
    if (isProviderNotFoundError(error)) return undefined;
    throw new Error(`System One host lookup failed: ${errorName(error)}`);
  }
}

/** One retry after a short delay: a host can answer provider-not-found for a
 *  provider it is still loading. A location that is not found is not retried. */
export async function lookup(
  client: V2HostApi,
  providerID: string,
  directory: string,
  signal: AbortSignal,
  delay: (ms: number) => Promise<void>,
): Promise<Lookup | undefined> {
  const first = await getOnce(client, providerID, directory, signal);
  if (first !== undefined) return first;
  await withAbort(delay(RETRY_DELAY_MS), signal);
  return getOnce(client, providerID, directory, signal);
}

/** The key and URL in the answer's settings, once it names this location. */
export function credentialsFrom(
  result: Lookup,
  directory: string,
): ProviderCredentials | undefined {
  if (canonical(result.location.directory) !== canonical(directory))
    throw new Error("Reviewer provider settings belong to another location");
  const apiKey = text(result.data.settings?.apiKey);
  const baseURL = text(result.data.settings?.baseURL);
  if (apiKey === undefined && baseURL === undefined) return undefined;
  return {
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(baseURL === undefined ? {} : { baseURL }),
  };
}
