import { modelLabel } from "./attribution.ts";

/** Keyed by the exact text `systemOneRoutingWarnings` emits; a reworded
 *  warning falls back to its full text. */
const SHORT_WARNINGS: Readonly<Record<string, string>> = {
  'systemOneEscalation "reasoning-first" is inactive: no escalationReviewer is configured; System One escalations still go to you':
    "reasoning-first inactive (no escalationReviewer)",
  'systemOneEscalation "reasoning-first" is inactive: the reviewer model is not a System One model':
    "reasoning-first inactive (model is not System One)",
  'reasoningReviewerAllowStrictness is not "strict", "balanced" or "permissive"; using "strict"':
    "allow strictness invalid (using strict)",
  'sessionSteeringStrictness is not "strict", "balanced" or "permissive"; using "strict"':
    "session steering invalid (using strict)",
  'otherPluginAskStrictness is not "strict", "balanced" or "permissive"; using "strict"':
    "other plugin ask invalid (using strict)",
  "systemOneDenialReview is inactive: no escalationReviewer is configured; System One denials stay final":
    "denial review inactive (no escalationReviewer)",
  "systemOneDenialReview is inactive: the reviewer model is not a System One model":
    "denial review inactive (model is not System One)",
};

const UNBENCHMARKED = /^(\S+) has not been benchmarked as a reviewer/;
const INCOMPATIBLE = /^(\S+) is known to reject the reviewer's request/;
const PROVIDER_PREFIXES: readonly (readonly [string, string])[] = [
  ["systemOneProvider is inactive:", "systemOneProvider inactive"],
  ["systemOneProvider does not review:", "systemOneProvider does not review"],
  [
    "systemOneProvider has no modelIDs:",
    "systemOneProvider covers every model",
  ],
  ["systemOneProvider.apiKeyEnv is ", "systemOneProvider uses a built-in key"],
];

/** The sidebar's label for a config warning; its full text when it has none. */
export const shortWarning = (warning: string): string => {
  const known = SHORT_WARNINGS[warning];
  if (known !== undefined) return known;
  const provider = PROVIDER_PREFIXES.find(([prefix]) =>
    warning.startsWith(prefix),
  );
  if (provider !== undefined) return provider[1];
  const unbenchmarked = UNBENCHMARKED.exec(warning)?.[1];
  if (unbenchmarked !== undefined)
    return `${modelLabel(unbenchmarked)} not benchmarked`;
  const incompatible = INCOMPATIBLE.exec(warning)?.[1];
  if (incompatible !== undefined)
    return `${modelLabel(incompatible)} is incompatible`;
  return warning;
};
