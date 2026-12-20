import type { SystemOneProviderConfig } from "../../../kernel/reviewer-config.ts";
import {
  CONFIDENCE_FLOORS,
  REVIEW_BUDGET_BOUNDS,
  REVIEW_TIMEOUT,
} from "./config-knobs.ts";

/** The settings the panel can edit, one entry per key. The options and bounds
 *  are written out here; `validatePanelEdit` checks every value against the
 *  loader as well, and tests compare the two, so a value the loader would
 *  clamp or drop is refused. */

export type NonEmptyPath = readonly [string, ...string[]];

type Reload = "live" | "restart";

interface BaseSpec {
  readonly path: NonEmptyPath;
  /** Whether a running server picks up a change without restarting. */
  readonly reload: Reload;
  /** The key may be absent from the file (and removed again). */
  readonly optional?: boolean;
  /** What `unset` removes, when that is more than the key itself. */
  readonly unsetPath?: NonEmptyPath;
  /** A change can add config warnings the editor shows before saving. */
  readonly warnsBeforeSaving?: boolean;
}

export type KeySpec = BaseSpec &
  (
    | {
        readonly kind: "enum";
        readonly options: readonly string[];
        /** Moves that remove a safeguard. */
        readonly loosen?: readonly (readonly [from: string, to: string])[];
      }
    | { readonly kind: "bool"; readonly loosen?: "on-to-off" | "off-to-on" }
    | {
        readonly kind: "int" | "number";
        readonly min: number;
        readonly max: number;
        readonly loosen?: "lower";
      }
    | { readonly kind: "text"; readonly shape?: "provider/model" | "file-path" }
  );

export type PanelKey =
  | "enforcementMode"
  | "escalationMode"
  | "model"
  | "variant"
  | "escalationReviewerModel"
  | "systemOneEscalation"
  | "systemOneDenialReview"
  | "confidenceThreshold"
  | "systemOneConfidenceThreshold"
  | "systemOneReasoningThreshold"
  | "systemOneSupportingConfidenceThreshold"
  | "systemOneScopeAlignmentThreshold"
  | "systemOneIncompleteEvidenceConfidenceThreshold"
  | "timeoutMs"
  | "reviewBudgetMs"
  | "audit"
  | "auditPath"
  | "askDecisions"
  | "retainReviewSessions"
  | "debug";

/** A threshold: bounds from the loader's own table, lowering loosens it. */
function threshold<K extends keyof typeof CONFIDENCE_FLOORS>(
  key: K,
): Extract<KeySpec, { kind: "int" | "number" }> & {
  readonly kind: "number";
  readonly path: readonly [K];
  readonly loosen: "lower";
} {
  const [min, max] = CONFIDENCE_FLOORS[key];
  return {
    kind: "number",
    path: [key],
    reload: "restart",
    min,
    max,
    loosen: "lower",
  };
}

// biome-ignore lint/nursery/useExplicitType: `as const satisfies` keeps the literal options that PanelValueOf derives from; an annotation would widen them
export const PANEL_KEYS = {
  enforcementMode: {
    kind: "enum",
    path: ["enforcementMode"],
    reload: "restart",
    options: ["observe", "enforce"],
    loosen: [["enforce", "observe"]],
  },
  escalationMode: {
    kind: "enum",
    path: ["escalationMode"],
    reload: "restart",
    options: ["manual", "deny"],
    loosen: [["deny", "manual"]],
  },
  model: {
    kind: "text",
    path: ["model"],
    reload: "restart",
    shape: "provider/model",
  },
  variant: { kind: "text", path: ["variant"], reload: "restart" },
  escalationReviewerModel: {
    kind: "text",
    path: ["escalationReviewer", "model"],
    reload: "restart",
    shape: "provider/model",
    optional: true,
    unsetPath: ["escalationReviewer"],
  },
  systemOneEscalation: {
    kind: "enum",
    path: ["systemOneEscalation"],
    reload: "restart",
    options: ["standard", "reasoning-first"],
    loosen: [["standard", "reasoning-first"]],
  },
  systemOneDenialReview: {
    kind: "bool",
    path: ["systemOneDenialReview"],
    reload: "restart",
    loosen: "off-to-on",
  },
  confidenceThreshold: threshold("confidenceThreshold"),
  systemOneConfidenceThreshold: threshold("systemOneConfidenceThreshold"),
  systemOneReasoningThreshold: threshold("systemOneReasoningThreshold"),
  systemOneSupportingConfidenceThreshold: threshold(
    "systemOneSupportingConfidenceThreshold",
  ),
  systemOneScopeAlignmentThreshold: threshold(
    "systemOneScopeAlignmentThreshold",
  ),
  systemOneIncompleteEvidenceConfidenceThreshold: threshold(
    "systemOneIncompleteEvidenceConfidenceThreshold",
  ),
  timeoutMs: {
    kind: "int",
    path: ["timeoutMs"],
    reload: "restart",
    min: REVIEW_TIMEOUT.timeoutMs[0],
    max: REVIEW_TIMEOUT.timeoutMs[1],
    warnsBeforeSaving: true,
  },
  reviewBudgetMs: {
    kind: "int",
    path: ["reviewBudgetMs"],
    reload: "restart",
    min: REVIEW_BUDGET_BOUNDS[0],
    max: REVIEW_BUDGET_BOUNDS[1],
    optional: true,
    warnsBeforeSaving: true,
  },
  audit: {
    kind: "bool",
    path: ["audit"],
    reload: "restart",
    loosen: "on-to-off",
  },
  auditPath: {
    kind: "text",
    path: ["auditPath"],
    reload: "restart",
    shape: "file-path",
    optional: true,
  },
  askDecisions: { kind: "bool", path: ["askDecisions"], reload: "restart" },
  retainReviewSessions: {
    kind: "bool",
    path: ["retainReviewSessions"],
    reload: "restart",
  },
  debug: { kind: "bool", path: ["debug"], reload: "restart" },
} as const satisfies { readonly [K in PanelKey]: KeySpec };

type ValueOfSpec<S> = S extends {
  kind: "enum";
  options: readonly (infer O)[];
}
  ? O
  : S extends { kind: "bool" }
    ? boolean
    : S extends { kind: "int" | "number" }
      ? number
      : S extends { kind: "text" }
        ? string
        : never;

export type PanelValueOf<K extends PanelKey> = ValueOfSpec<
  (typeof PANEL_KEYS)[K]
>;

/** The panel values, a key being absent when it has no value. The System One
 *  provider is outside the scalar table: it holds names only (the variable that
 *  carries the API key, never its value). */
export type PanelSettings = { readonly [K in PanelKey]?: PanelValueOf<K> } & {
  readonly systemOneProvider?: SystemOneProviderConfig;
};

/** What the user chose for a key: a value (not yet checked) or removal. */
export type PanelChoice = { kind: "set"; value: unknown } | { kind: "unset" };

export type PanelEdit = {
  [K in PanelKey]:
    | { kind: "set"; key: K; value: PanelValueOf<K> }
    | { kind: "unset"; key: K };
}[PanelKey];
