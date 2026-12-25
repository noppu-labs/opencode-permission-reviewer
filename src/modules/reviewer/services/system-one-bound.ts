// The reviewer timeout around a System One call: the signal that carries it,
// and the failure text when it, rather than a cancelled review, ended the call.
import { APIConnectionError, APIError } from "@typesafe-ai/sdk";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type {
  ProviderCredentialResolver,
  ProviderCredentials,
} from "../ports.ts";

export const boundedSignal = (
  config: ReviewerConfig,
  signal: AbortSignal,
): AbortSignal =>
  AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs)]);

/** Whether the timeout, and not the review's own signal, ended the call. */
const timedOut = (bounded: AbortSignal, signal: AbortSignal): boolean =>
  bounded.aborted &&
  !signal.aborted &&
  bounded.reason instanceof Error &&
  bounded.reason.name === "TimeoutError";

type Failure = APIError | APIConnectionError;

const isFailure = (value: unknown): value is Failure =>
  value instanceof APIError || value instanceof APIConnectionError;

/** The real error behind a timeout: the error itself or its cause. */
function knownFailure(error: unknown): Failure | undefined {
  if (isFailure(error)) return error;
  const cause = error instanceof Error ? error.cause : undefined;
  return isFailure(cause) ? cause : undefined;
}

/** The error to surface for a failed request: a timeout reads as one. */
export const requestFailure = (
  error: unknown,
  config: ReviewerConfig,
  bounded: AbortSignal,
  signal: AbortSignal,
): unknown => {
  if (!timedOut(bounded, signal)) return error;
  const message = `System One request timed out after ${config.timeoutMs} ms`;
  const cause = knownFailure(error);
  return cause === undefined
    ? new Error(message)
    : new Error(message, { cause });
};

/** Waits for a host lookup, or fails when the bound ends first, so a lookup
 *  that ignores its signal cannot outlast the reviewer timeout. */
function lookupWithin<T>(
  lookup: Promise<T>,
  config: ReviewerConfig,
  bounded: AbortSignal,
  signal: AbortSignal,
): Promise<T> {
  const failure = (): Error => {
    if (timedOut(bounded, signal))
      return new Error(
        `System One host lookup timed out after ${config.timeoutMs} ms`,
      );
    const reason: unknown = bounded.reason;
    return reason instanceof Error ? reason : new Error(String(reason));
  };
  return new Promise<T>((resolve, reject) => {
    if (bounded.aborted) {
      reject(failure());
      return;
    }
    const onAbort = (): void => reject(failure());
    bounded.addEventListener("abort", onAbort, { once: true });
    lookup.then(
      (value) => {
        bounded.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        bounded.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** The host's credentials for a provider, or none without a resolver. */
export const hostCredentials = async (
  config: ReviewerConfig,
  resolveCredentials: ProviderCredentialResolver | undefined,
  providerID: string,
  signals: { bounded: AbortSignal; signal: AbortSignal },
): Promise<ProviderCredentials | undefined> =>
  resolveCredentials === undefined
    ? undefined
    : lookupWithin(
        Promise.resolve().then(() =>
          resolveCredentials(providerID, signals.bounded),
        ),
        config,
        signals.bounded,
        signals.signal,
      );
