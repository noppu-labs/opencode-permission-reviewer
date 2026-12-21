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

export type PanelValueOf<K extends PanelKey> = ValueOfSpec<
  (typeof PANEL_KEYS)[K]
>;

/** The panel values, a key being absent when it has no value. */
export type PanelSettings = { readonly [K in PanelKey]?: PanelValueOf<K> };

export type PanelEdit = {
  [K in PanelKey]:
    | { kind: "set"; key: K; value: PanelValueOf<K> }
    | { kind: "unset"; key: K };
}[PanelKey];
