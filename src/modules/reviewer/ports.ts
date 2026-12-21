import type { ReviewerConfig } from "../../kernel/reviewer-config.ts";

export interface ProviderCredentials {
  readonly apiKey?: string;
  readonly baseURL?: string;
}

/** Looks up a provider's key and base URL in the host's settings. */
export type ProviderCredentialResolver = (
  providerID: string,
  signal: AbortSignal,
) => Promise<ProviderCredentials | undefined>;

export interface ReviewOptions {
  /** The config this review runs under. A backend reads only its live keys
   *  from it (see live-keys.ts) and keeps its startup config for the rest. */
  readonly config?: ReviewerConfig | undefined;
  readonly resolveCredentials?: ProviderCredentialResolver | undefined;
}
