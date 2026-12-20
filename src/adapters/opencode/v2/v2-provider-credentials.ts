// The V2 host's provider settings for the generic System One provider, read at
// one shared isolated location. The host merges a repository's `opencode.json`
// for the location it is asked about, so the lookup is made only there and a
// failure to open that location is an error, never a fallback.
import type { Plugin } from "@opencode/plugin";
import type {
  ProviderCredentialResolver,
  ProviderCredentials,
} from "../../../modules/reviewer/ports.ts";
import type { V2HostApi } from "./host-api.ts";
import {
  credentialsFrom,
  IsolationUnavailableError,
  lookup,
} from "./v2-provider-lookup.ts";
import {
  openReviewerLocation,
  type ReviewerLocation,
} from "./v2-review-location.ts";
import { withAbort } from "./with-abort.ts";

type Context = Parameters<Plugin.Plugin["setup"]>[0];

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

const wait = (ms: number): Promise<void> =>
  new Promise<void>((done) => setTimeout(done, ms));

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

  const discarded = new WeakSet<ReviewerLocation>();
  /** Drops a location the host no longer has. A late failure from an old
   *  location leaves a newer cached one alone, and each is released once. */
  const discard = async (
    opened: ReviewerLocation,
    cached: Promise<ReviewerLocation>,
  ): Promise<void> => {
    if (location === cached) location = undefined;
    if (discarded.has(opened)) return;
    discarded.add(opened);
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
    const cached = ensureLocation(client);
    const opened = await withAbort(cached, signal);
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
      if (error instanceof IsolationUnavailableError)
        await discard(opened, cached);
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
      if (!opened || discarded.has(opened)) return;
      discarded.add(opened);
      try {
        await opened.dispose();
      } finally {
        opened.release();
      }
    },
  };
}
