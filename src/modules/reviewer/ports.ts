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
  readonly resolveCredentials?: ProviderCredentialResolver | undefined;
}
