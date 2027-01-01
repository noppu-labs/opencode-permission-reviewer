import {
  type EscalationReviewerConfig,
  FIXED_MODEL_VARIANT,
  MODEL_DEFAULT_VARIANT,
  SESSION_MODEL,
  type SystemOneProviderConfig,
} from "../../../kernel/reviewer-config.ts";
import { nonEmptyStringOr } from "../models/config-fields.ts";
import { boundedInteger } from "../models/config-knobs.ts";
import {
  genericSystemOneProvider,
  SYSTEM_ONE_PROVIDERS,
  type SystemOneProvider,
} from "../models/system-one-providers.ts";

export interface ModelRef {
  readonly providerID: string;
  readonly modelID: string;
}

export function splitModel(model: string): ModelRef {
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) {
    throw new Error(
      `Invalid reviewer model "${model}"; expected provider/model`,
    );
  }
  return {
    providerID: model.slice(0, slash),
    modelID: model.slice(slash + 1),
  };
}

/** The fixed table wins for an id it accepts; otherwise the generic provider
 *  applies to a model on its provider ID that it accepts. */
export function systemOneProviderFor(
  model: string,
  generic?: SystemOneProviderConfig,
): (ModelRef & { readonly provider: SystemOneProvider }) | undefined {
  let parsed: ModelRef;
  try {
    parsed = splitModel(model);
  } catch {
    return;
  }
  const fixed = Object.hasOwn(SYSTEM_ONE_PROVIDERS, parsed.providerID)
    ? SYSTEM_ONE_PROVIDERS[parsed.providerID]
    : undefined;
  if (fixed?.accepts(parsed.modelID)) return { provider: fixed, ...parsed };
  if (generic?.providerID !== parsed.providerID) return;
  const provider = genericSystemOneProvider(generic);
  if (!provider.accepts(parsed.modelID)) return;
  return { provider, ...parsed };
}

export function isSystemOneReviewerModel(
  model: string,
  generic?: SystemOneProviderConfig,
): boolean {
  // System One models use the typed System One API rather than a chat-session transport.
  return systemOneProviderFor(model, generic) !== undefined;
}

function isUnpaddedText(text: string): boolean {
  return text !== "" && text === text.trim();
}

/** A provider, a slash, then a model that does not itself start with one, with
 *  no whitespace around either. The model may hold more slashes, as in
 *  `openrouter/vendor/model`. */
export function isProviderModelId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const slash = value.indexOf("/");
  if (slash === -1) return false;
  const model = value.slice(slash + 1);
  return (
    isUnpaddedText(value.slice(0, slash)) &&
    isUnpaddedText(model) &&
    !model.startsWith("/")
  );
}

export function isReviewerModel(value: unknown): value is string {
  return value === SESSION_MODEL || isProviderModelId(value);
}

/** A followed session model: a provider, a slash, then a model that may begin
 *  with a slash, as `llamacpp//models/q.gguf` does, with no blanks around either. */
export function isFollowedModelId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const slash = value.indexOf("/");
  if (slash === -1) return false;
  return (
    isUnpaddedText(value.slice(0, slash)) &&
    isUnpaddedText(value.slice(slash + 1))
  );
}

/** The variant for the model that was RESOLVED: the one the config sets, else
 *  the built-in default for that model. */
export function resolveVariant(model: string, variant: unknown): string {
  return nonEmptyStringOr(
    variant,
    model === SESSION_MODEL ? MODEL_DEFAULT_VARIANT : FIXED_MODEL_VARIANT,
  );
}

/** The escalation reviewer object with a provider/model id that is not a
 *  System One model, or undefined when the value cannot be one. */
function escalationReviewerSource(
  value: unknown,
  generic: SystemOneProviderConfig | undefined,
): (Record<string, unknown> & { model: string }) | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return;
  const source = value as Record<string, unknown>;
  if (
    !isProviderModelId(source.model) ||
    isSystemOneReviewerModel(source.model, generic)
  )
    return;
  return source as Record<string, unknown> & { model: string };
}

export function resolveEscalationReviewer(
  value: unknown,
  timeoutMs: number,
  generic?: SystemOneProviderConfig,
): EscalationReviewerConfig | undefined {
  const source = escalationReviewerSource(value, generic);
  if (source === undefined) return;
  return {
    model: source.model,
    variant: nonEmptyStringOr(source.variant, FIXED_MODEL_VARIANT),
    outputFormat: source.outputFormat === "text" ? "text" : "json_schema",
    timeoutMs: boundedInteger(source.timeoutMs, timeoutMs, 5_000, 600_000),
  };
}

export function isValidEscalationReviewer(
  value: unknown,
  generic?: SystemOneProviderConfig,
): boolean {
  const source = escalationReviewerSource(value, generic);
  if (source === undefined) return false;
  return (
    (source.variant === undefined ||
      (typeof source.variant === "string" && source.variant !== "")) &&
    (source.outputFormat === undefined ||
      source.outputFormat === "text" ||
      source.outputFormat === "json_schema") &&
    (source.timeoutMs === undefined || Number.isInteger(source.timeoutMs))
  );
}
