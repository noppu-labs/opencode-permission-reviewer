// The V2 host's provider settings for the generic System One provider, read at
// one shared isolated location. The host merges a repository's `opencode.json`
// for the location it is asked about, so the lookup is made only there and a
// failure to open that location is an error, never a fallback.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import {
  isLocationNotFoundError,
  isProviderNotFoundError,
} from "@opencode/client";
import type { Plugin } from "@opencode/plugin";
import type {
  ProviderCredentialResolver,
  ProviderCredentials,
} from "../../../modules/reviewer/ports.ts";
import type { V2HostApi } from "./host-api.ts";
import {
  openReviewerLocation,
  type ReviewerLocation,
} from "./v2-review-location.ts";
import { withAbort } from "./with-abort.ts";

type Context = Parameters<Plugin.Plugin["setup"]>[0];

const RETRY_DELAY_MS = 250;

export interface V2ProviderCredentialsOptions {
  /** Where isolated locations are created; tests pass a scratch path. */
  locationBase?: string | undefined;
  open?: typeof openReviewerLocation | undefined;
  delay?: ((ms: number) => Promise<void>) | undefined;
}

export interface V2ProviderCredentials {
  resolver(client: V2HostApi): ProviderCredentialResolver;
  dispose(): Promise<void>;
}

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

const wait = (ms: number): Promise<void> =>
  new Promise<void>((done) => setTimeout(done, ms));

type Lookup = Awaited<ReturnType<V2HostApi["provider"]["get"]>>;

/** One request, mapping the host's errors: a missing location is isolation
 *  unavailable; a missing provider is `undefined`. */
async function getOnce(
  client: V2HostApi,
  providerID: string,
  directory: string,
  signal: AbortSignal,
): Promise<Lookup | undefined> {
  try {
    return await withAbort(
      client.provider.get({ providerID, location: { directory } }, { signal }),
      signal,
    );
  } catch (error) {
    if (isLocationNotFoundError(error))
      throw new Error("reviewer isolation unavailable", { cause: error });
    if (isProviderNotFoundError(error)) return undefined;
    throw error;
  }
}

/** One retry after a short delay: a host can answer not-found for a location
 *  that exists while it is still loading it. */
async function lookup(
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
function credentialsFrom(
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

export function createV2ProviderCredentials(
  options: V2ProviderCredentialsOptions = {},
): V2ProviderCredentials {
  const open = options.open ?? openReviewerLocation;
  const delay = options.delay ?? wait;
  const closing = new AbortController();
  const lookups = new Set<Promise<unknown>>();
  let location: Promise<ReviewerLocation> | undefined;

  const ensureLocation = (client: V2HostApi): Promise<ReviewerLocation> => {
    if (location) return location;
    const opening = open(
      client,
      {
        closing: (): boolean => closing.signal.aborted,
        // Nothing to guard: this location only answers provider lookups.
        register: async (_ctx: Context) => async (): Promise<void> => {},
        signal: closing.signal,
      },
      options.locationBase,
    );
    location = opening;
    // A failed open is not cached, so a later review retries it.
    opening.catch(() => {
      if (location === opening) location = undefined;
    });
    return opening;
  };

  const discard = async (opened: ReviewerLocation): Promise<void> => {
    location = undefined;
    try {
      await opened.dispose();
    } catch {
      // The location is already gone.
    } finally {
      opened.release();
    }
  };

  const read = async (
    client: V2HostApi,
    providerID: string,
    signal: AbortSignal,
  ): Promise<ProviderCredentials | undefined> => {
    if (closing.signal.aborted)
      throw new Error("Reviewer provider lookup is shutting down");
    const opened = await withAbort(ensureLocation(client), signal);
    try {
      const result = await lookup(
        client,
        providerID,
        opened.directory,
        signal,
        delay,
      );
      return result && credentialsFrom(result, opened.directory);
    } catch (error) {
      // The host no longer has this location: the next review opens another.
      if (error instanceof Error && isLocationNotFoundError(error.cause))
        await discard(opened);
      throw error;
    }
  };

  return {
    resolver:
      (client: V2HostApi): ProviderCredentialResolver =>
      (providerID: string, signal: AbortSignal) => {
        const pending = read(client, providerID, signal);
        lookups.add(pending);
        const forget = (): void => {
          lookups.delete(pending);
        };
        pending.then(forget, forget);
        return pending;
      },
    dispose: async (): Promise<void> => {
      await Promise.allSettled([...lookups]);
      closing.abort(new Error("Reviewer provider lookup is shutting down"));
      const opened = await location?.catch(() => undefined);
      if (!opened) return;
      try {
        await opened.dispose();
      } finally {
        opened.release();
      }
    },
  };
}
