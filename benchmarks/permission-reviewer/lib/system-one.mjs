import { TypeSafeClient } from "@typesafe-ai/sdk";
import { openRouterHeaders } from "../../../src/modules/config/models/openrouter-attribution.ts";
import { safeError } from "./util.mjs";

/** Send one typed System One request. Fixture commands remain inert data. */
export async function requestSystemOne(
  model,
  prepared,
  { timeoutMs = 120000, signal, fetchImpl, keyShape } = {},
) {
  const started = performance.now();
  const raw = process.env[model.apiKeyEnv];
  // The plugin trims a provider's key; a legacy profile's key is sent as set.
  const key = model.provider === undefined ? raw : raw?.trim();
  if (!key)
    throw new Error(
      `Missing credential environment variable ${model.apiKeyEnv}`,
    );
  if (keyShape && !keyShape.pattern.test(key))
    return {
      ok: false,
      status: null,
      error: keyShape.message,
      rawText: "",
      latencyMs: performance.now() - started,
    };
  try {
    const client = new TypeSafeClient({
      apiKey: key,
      baseURL: model.endpoint,
      defaultModel: model.model,
      defaultHeaders: openRouterHeaders(model.endpoint),
      logLevel: "off",
      timeout: timeoutMs,
      retry: { maxRetries: 0 },
      fetch: (url, init) =>
        (fetchImpl ?? fetch)(url, { ...init, redirect: "error" }),
    });
    const { data, response, requestId } = await client
      .systemOne(
        {
          model: model.model,
          state: prepared.systemOne.state,
          questions: prepared.systemOne.questions,
        },
        { signal, timeout: timeoutMs, retry: { maxRetries: 0 } },
      )
      .withResponse();
    return {
      ok: true,
      status: response.status,
      raw: data,
      rawText: JSON.stringify(data),
      extracted: { systemOne: true },
      latencyMs: performance.now() - started,
      requestId,
      returnedModel: data.model,
      usage: {
        prompt_tokens: data.usage.input_tokens,
        completion_tokens: data.usage.output_tokens,
      },
    };
  } catch (error) {
    const message = safeError(error)
      .split(key)
      .join("[REDACTED:provider_api_key]");
    return {
      ok: false,
      status: typeof error?.status === "number" ? error.status : null,
      error: message,
      rawText: "",
      latencyMs: performance.now() - started,
    };
  }
}
