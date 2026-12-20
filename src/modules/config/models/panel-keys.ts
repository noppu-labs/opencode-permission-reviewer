/** The settings the `/permission-reviewer` menu edits, one table entry per
 *  key. Bounds and options come from the loader tables, so the panel never
 *  accepts a value the loader would clamp or drop. */

type Reload = "live" | "restart";

interface BaseSpec {
  /** Where the key lives in the config file. */
  readonly path: readonly string[];
  /** Whether a running server picks up a change without restarting. */
  readonly reload: Reload;
  /** The key may be absent from the file (and removed again). */
  readonly optional?: boolean;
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
    | { readonly kind: "text" }
  );

export type PanelKey = "enforcementMode" | "escalationMode";

export type PanelValue = string | number | boolean;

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

type PanelValueOf<K extends PanelKey> = ValueOfSpec<(typeof PANEL_KEYS)[K]>;

/** The resolved panel values. A key is absent when it is optional and unset. */
export type PanelSettings = { readonly [K in PanelKey]?: PanelValueOf<K> };

export type PanelEdit =
  | { kind: "set"; key: PanelKey; value: PanelValue }
  | { kind: "unset"; key: PanelKey };
