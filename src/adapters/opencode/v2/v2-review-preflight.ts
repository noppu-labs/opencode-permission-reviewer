import {
  MODEL_DEFAULT_VARIANT,
  type ReviewerConfig,
} from "../../../kernel/reviewer-config.ts";
import { DEFAULT_CONFIG } from "../../../modules/config/services/config.ts";
import {
  contextWindowTokens,
  type ReviewerModelFacts,
} from "../../../modules/review/services/model-window.ts";
import type { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";
import {
  fittedReviewer,
  sessionModelUnavailable,
} from "../../../modules/review/services/session-reviewer.ts";
import { isRecord } from "../../../utils/is-record.ts";
import type { V2HostApi } from "./host-api.ts";
import {
  findCatalogModel,
  type ListedModel,
  type ModelCatalog,
  modelListRequest,
} from "./v2-model-catalog.ts";
import { withAbort } from "./with-abort.ts";

/** OpenCode 2 adds the decision tool (1,153 characters of JSON on 2.0.22,
 *  2.2.5 and 2.7.0) and the tool text (78), rounded up to 1,500. */
const V2_ADDED_CHARS = 1_500;

export function catalogModelFacts(
  model: ListedModel,
): Extract<ReviewerModelFacts, { listed: true }> {
  const limit: Record<string, unknown> = isRecord(model.limit)
    ? model.limit
    : {};
  const contextTokens = contextWindowTokens(limit.context, limit.input);
  const capabilities: Record<string, unknown> = isRecord(model.capabilities)
    ? model.capabilities
    : {};
  const tools =
    typeof capabilities.tools === "boolean" ? capabilities.tools : undefined;
  const variants = Array.isArray(model.variants)
    ? model.variants.flatMap((item) =>
        isRecord(item) && typeof item.id === "string" ? [item.id] : [],
      )
    : undefined;
  return {
    listed: true,
    ...(contextTokens === undefined ? {} : { contextTokens }),
    addedChars: V2_ADDED_CHARS,
    ...(tools === undefined ? {} : { tools }),
    ...(variants === undefined ? {} : { variants }),
  };
}

/** Fail unless the host reports this location MCP-free. */
async function assertNoMcpServers(
  client: V2HostApi,
  directory: string,
  attempt: ReviewAttempt,
  signal: AbortSignal,
): Promise<void> {
  const inventory = await attempt.wait(
    client.mcp.list({ location: { directory } }, { signal }),
  );
  if (inventory.location.directory !== directory)
    throw new Error("Reviewer MCP inventory belongs to another location");
  if (inventory.data.length > 0)
    throw new Error("Reviewer isolation location contains MCP servers");
}

/**
 * `default` always means no variant, even when a model lists that name. A
 * missing `medium` falls back to the model's own default even when it was set
 * explicitly, because the resolved config cannot tell it apart from the
 * built-in default. Any other missing variant fails closed.
 */
export function selectVariant(
  configured: string,
  available: readonly string[],
): string | undefined {
  if (!configured || configured === MODEL_DEFAULT_VARIANT) return undefined;
  if (available.includes(configured)) return configured;
  if (configured === DEFAULT_CONFIG.variant) return undefined;
  const offered = available.length
    ? `model offers: ${available.join(", ")}`
    : "model has no variants";
  throw new Error(
    `Reviewer variant "${configured}" is unavailable (${offered})`,
  );
}

function assertReviewerModel(
  model: ListedModel | undefined,
  config: ReviewerConfig,
  attempt: ReviewAttempt,
): { variant: string | undefined } {
  if (attempt.reviewer !== undefined) {
    if (!model)
      throw new Error(sessionModelUnavailable(attempt.reviewer.model));
    const fitted = fittedReviewer(attempt.reviewer, catalogModelFacts(model));
    attempt.reviewer = fitted;
    return {
      variant:
        fitted.variant === MODEL_DEFAULT_VARIANT ? undefined : fitted.variant,
    };
  }
  if (!model) throw new Error("Reviewer model is unavailable");
  const facts = catalogModelFacts(model);
  const variant = selectVariant(config.variant, facts.variants ?? []);
  if (config.outputFormat === "json_schema" && !facts.tools) {
    throw new Error("Reviewer model does not support structured tool output");
  }
  return { variant };
}

/** Fail before any session exists unless the location and its model can review. */
export async function assertReviewerLocation(
  client: V2HostApi,
  directory: string,
  attempt: ReviewAttempt,
  { providerID, modelID }: { providerID: string; modelID: string },
  config: ReviewerConfig,
  signal: AbortSignal,
  modelCatalog?: Promise<ModelCatalog>,
): Promise<{ variant: string | undefined }> {
  await assertNoMcpServers(client, directory, attempt, signal);
  const catalog =
    modelCatalog === undefined
      ? await attempt.wait(modelListRequest(client, directory, signal))
      : await withAbort(modelCatalog, signal);
  const found = findCatalogModel(catalog, providerID, modelID);
  if (found === undefined)
    throw new Error("OpenCode returned no usable model list");
  return assertReviewerModel(
    found.listed ? found.model : undefined,
    config,
    attempt,
  );
}
