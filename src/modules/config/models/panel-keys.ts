import { CONFIDENCE_FLOORS } from "./config-knobs.ts";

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
    | { readonly kind: "text"; readonly shape?: "provider/model" }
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
  | "systemOneIncompleteEvidenceConfidenceThreshold";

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

/** The panel values, a key being absent when it has no value. */
export type PanelSettings = { readonly [K in PanelKey]?: PanelValueOf<K> };

/** What the user chose for a key: a value (not yet checked) or removal. */
export type PanelChoice = { kind: "set"; value: unknown } | { kind: "unset" };

export type PanelEdit = {
  [K in PanelKey]:
    | { kind: "set"; key: K; value: PanelValueOf<K> }
    | { kind: "unset"; key: K };
}[PanelKey];
