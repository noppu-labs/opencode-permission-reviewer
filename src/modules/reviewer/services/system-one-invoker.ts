// The Jev request: the state Jev answers on, and the transport, a TypeSafe
// client per provider with its API key, endpoint and retry policy, bounded by
// the reviewer timeout.
import { TypeSafeClient } from "@typesafe-ai/sdk";
import type {
  ReviewerConfig,
  SystemOneProviderConfig,
} from "../../../kernel/reviewer-config.ts";
import { redactSecrets } from "../../../utils/redact.ts";
import { systemOneProviderFor } from "../../config/services/reviewer-model.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import { buildEvidenceResult } from "../../context/services/prompt/context.ts";
import {
  DEFAULT_TENANT_POLICY,
  REVIEWER_SYSTEM_PROMPT,
} from "../../context/services/prompt/policy.ts";
import type { ProviderCredentialResolver } from "../ports.ts";
import type { SystemOneState } from "./review.ts";
import {
  boundedSignal,
  hostCredentials,
  requestFailure,
} from "./system-one-bound.ts";
import {
  type Fetch,
  genericEndpoint,
  withoutRedirects,
  withUserAgent,
} from "./system-one-endpoint.ts";
import { withoutKey } from "./system-one-key-scrub.ts";
import { SYSTEM_ONE_QUESTIONS } from "./system-one-questions.ts";

export type SystemOneInvoke = (
  state: SystemOneState,
  signal: AbortSignal,
) => Promise<unknown>;

/** The state Jev answers on. Marks the envelope's action evidence incomplete
 *  when the rendered evidence is. */
export function systemOneState(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): SystemOneState {
  const evidence = buildEvidenceResult(envelope, config);
  envelope.actionEvidenceComplete =
    envelope.actionEvidenceComplete !== false &&
    evidence.actionEvidenceComplete;
  return {
    trustedPolicy: {
      reviewer: REVIEWER_SYSTEM_PROMPT,
      tenant: redactSecrets(config.policy ?? DEFAULT_TENANT_POLICY),
    },
    untrustedEvidence: evidence.text,
  };
}

// Retry only failures that can recover: request timeouts, rate limits and
// transient gateway or server errors, plus connection failures and timeouts.
// The SDK applies exponential backoff with jitter and honors Retry-After.
const SYSTEM_ONE_RETRY = {
  maxRetries: 3,
  backoffInitialMs: 500,
  backoffMaxMs: 5000,
  httpStatuses: new Set([408, 429, 500, 502, 503, 504]),
  respectRetryAfter: true,
  maxRetryAfterMs: 60000,
  apiConnectionError: true,
  apiTimeoutError: true,
};

function buildClient(
  config: ReviewerConfig,
  endpoint: { apiKey: string; baseURL: string | undefined; modelID: string },
  fetchImpl: Fetch | undefined,
): TypeSafeClient {
  const { apiKey, baseURL, modelID } = endpoint;
  return new TypeSafeClient({
    apiKey,
    ...(baseURL ? { baseURL } : {}),
    defaultModel: modelID,
    logLevel: "off",
    timeout: config.timeoutMs,
    retry: SYSTEM_ONE_RETRY,
    fetch: withUserAgent(fetchImpl),
  });
}

async function ask(
  client: TypeSafeClient,
  config: ReviewerConfig,
  modelID: string,
  state: SystemOneState,
  signal: AbortSignal,
): Promise<unknown> {
  const { data } = await client
    .systemOne(
      { model: modelID, state, questions: SYSTEM_ONE_QUESTIONS },
      { signal, timeout: config.timeoutMs },
    )
    .withResponse();
  return data;
}

/** The generic provider: its endpoint and key are chosen on each call, after
 *  the host lookup when the trusted file leaves either one unset. */
function genericInvoker(
  config: ReviewerConfig,
  generic: SystemOneProviderConfig,
  modelID: string,
  fetchImpl: Fetch | undefined,
  resolveCredentials: ProviderCredentialResolver | undefined,
): SystemOneInvoke {
  const explicit =
    generic.apiKeyEnv !== undefined && generic.baseURL !== undefined;
  return async (state: SystemOneState, signal: AbortSignal) => {
    const bounded = boundedSignal(config, signal);
    const host = explicit
      ? undefined
      : await hostCredentials(config, resolveCredentials, generic.providerID, {
          bounded,
          signal,
        });
    const endpoint = genericEndpoint({
      generic,
      host,
      label: config.model,
      hostLookup: !explicit && resolveCredentials !== undefined,
    });
    const client = buildClient(
      config,
      { ...endpoint, modelID },
      withoutRedirects(fetchImpl),
    );
    try {
      return await ask(client, config, modelID, state, bounded);
    } catch (error) {
      throw withoutKey(
        requestFailure(error, config, bounded, signal),
        endpoint.apiKey,
      );
    }
  };
}

export function createSystemOneInvoker(
  config: ReviewerConfig,
  fetchImpl?: Fetch,
  resolveCredentials?: ProviderCredentialResolver,
): SystemOneInvoke {
  const resolved = systemOneProviderFor(config.model, config.systemOneProvider);
  if (!resolved)
    throw new Error(`Unsupported System One reviewer model ${config.model}`);
  const { provider, modelID } = resolved;
  const reason = provider.incompatibleReason?.(modelID);
  if (reason)
    throw new Error(
      `${config.model} is known to reject the reviewer's request (${reason})`,
    );
  if (provider.generic) {
    // A generic provider is resolved only from `config.systemOneProvider`.
    if (config.systemOneProvider === undefined)
      throw new Error(`Missing systemOneProvider for ${config.model}`);
    return genericInvoker(
      config,
      config.systemOneProvider,
      modelID,
      fetchImpl,
      resolveCredentials,
    );
  }
  const { keyEnv } = provider;
  // Every built-in provider names its key variable.
  const apiKey = keyEnv === undefined ? undefined : process.env[keyEnv]?.trim();
  if (!apiKey)
    throw new Error(
      `Missing ${keyEnv ?? "API key"} for System One reviewer ${config.model}`,
    );
  if (provider.keyShape && !provider.keyShape.pattern.test(apiKey))
    throw new Error(provider.keyShape.message);
  const client = buildClient(
    config,
    { apiKey, baseURL: provider.baseURL, modelID },
    withoutRedirects(fetchImpl),
  );
  return async (state: SystemOneState, signal: AbortSignal) => {
    const bounded = boundedSignal(config, signal);
    try {
      return await ask(client, config, modelID, state, bounded);
    } catch (error) {
      throw withoutKey(requestFailure(error, config, bounded, signal), apiKey);
    }
  };
}
