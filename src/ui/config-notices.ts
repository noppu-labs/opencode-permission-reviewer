// The server's config warnings in the TUI: each distinct entry is part of one
// toast per TUI session, and a one-line sidebar summary stays while any
// remain. The same `status` read also names the server's reasoning reviewer.
import {
  leftOutCount,
  leftOutLine,
} from "../modules/status/services/ui-status-extras.ts";
import { asObjectLike } from "../utils/is-record.ts";
import { modelLabel } from "./attribution.ts";

interface NoticeLists {
  configWarnings?: readonly string[] | undefined;
  configDegraded?: readonly string[] | undefined;
}

export interface ConfigToast {
  variant: "warning" | "error";
  title: string;
  message: string;
}

export interface SidebarLine {
  text: string;
  tone: "warning" | "error";
}

/** Keyed by the exact text `systemOneRoutingWarnings` emits; a reworded
 *  warning falls back to its full text. */
const SHORT_WARNINGS: Readonly<Record<string, string>> = {
  'systemOneEscalation "reasoning-first" is inactive: no escalationReviewer is configured; System One escalations still go to you':
    "reasoning-first inactive (no escalationReviewer)",
  'systemOneEscalation "reasoning-first" is inactive: the reviewer model is not a System One model':
    "reasoning-first inactive (model is not System One)",
  "systemOneDenialReview is inactive: no escalationReviewer is configured; System One denials stay final":
    "denial review inactive (no escalationReviewer)",
  "systemOneDenialReview is inactive: the reviewer model is not a System One model":
    "denial review inactive (model is not System One)",
};

const UNBENCHMARKED = /^(\S+) has not been benchmarked as a reviewer/;
const INCOMPATIBLE = /^(\S+) is known to reject the reviewer's request/;
const PROVIDER_PREFIXES: readonly (readonly [string, string])[] = [
  ["systemOneProvider is inactive:", "systemOneProvider inactive"],
  [
    "systemOneProvider has no modelIDs:",
    "systemOneProvider covers every model",
  ],
  ["systemOneProvider.apiKeyEnv is ", "systemOneProvider uses a built-in key"],
];

const shortWarning = (warning: string): string => {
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

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];

/** Neither host limits a toast's text, but it stays for seconds and is at most
 *  60 columns wide. */
const MAX_TOAST_ENTRIES = 3;

const isNamed = (entry: string): boolean => leftOutCount(entry) === 0;

/** How many entries the lists stand for, those a status left out included. */
const entryCount = (entries: readonly string[]): number =>
  entries.reduce((sum, entry) => sum + (leftOutCount(entry) || 1), 0);

function disabledText(reasons: readonly string[]): string {
  const why = reasons.length === 0 ? "" : `: ${reasons.join("; ")}`;
  return `Automatic approval is disabled${why}.`;
}

/** One toast for all entries, degraded reasons first, because a host shows only
 *  the newest toast. It counts the entries past the third. No dedupe here:
 *  `ConfigNotices.update` passes each entry once per session. */
export function configToast(
  warnings: readonly string[],
  degraded: readonly string[],
): ConfigToast | undefined {
  if (warnings.length + degraded.length === 0) return;
  const reasons = degraded.filter(isNamed).slice(0, MAX_TOAST_ENTRIES);
  const named = warnings
    .filter(isNamed)
    .slice(0, MAX_TOAST_ENTRIES - reasons.length);
  const leftOut =
    entryCount([...degraded, ...warnings]) - reasons.length - named.length;
  const isDegraded = degraded.length > 0;
  return {
    variant: isDegraded ? "error" : "warning",
    title: `Permission reviewer config${isDegraded ? " degraded" : ""}`,
    message: [
      ...(isDegraded ? [disabledText(reasons)] : []),
      ...named,
      ...(leftOut === 0 ? [] : [leftOutLine(leftOut, "config warning")]),
    ].join("\n"),
  };
}

/** The sidebar summary: the only entry, or the count and the first, degraded
 *  reasons first; undefined for a healthy config. */
export function sidebarLine(
  warnings: readonly string[],
  degraded: readonly string[],
): SidebarLine | undefined {
  const items = [
    ...degraded.map((reason) => `auto-approval disabled (${reason})`),
    ...warnings.map(shortWarning),
  ];
  const first = items[0];
  if (first === undefined) return;
  const tone: SidebarLine["tone"] = degraded.length > 0 ? "error" : "warning";
  const icon = tone === "error" ? "✕" : "⚠";
  const count = entryCount([...degraded, ...warnings]);
  const body =
    items.length === 1 ? first : `${count} config warnings · ${first}`;
  return { text: `${icon} reviewer: ${body}`, tone };
}

export class ConfigNotices {
  private readonly shown = new Set<string>();
  private warnings: readonly string[] = [];
  private degraded: readonly string[] = [];
  private reviewer: string | undefined;

  constructor(private readonly show: (toast: ConfigToast) => void) {}

  /** The server's `escalationReviewer` model from the last applied `status`
   *  read; undefined before one, after `reset`, or when none is configured. */
  get reasoningModel(): string | undefined {
    return this.reviewer;
  }

  /** For another directory's server. Keeps `shown`, so an entry already
   *  toasted is not toasted again. */
  reset(): void {
    this.reviewer = undefined;
    this.update({});
  }

  /** Takes the server's current lists (absent means none) and shows one toast
   *  for the entries not yet part of one in this TUI session. */
  update(lists: NoticeLists): void {
    this.warnings = lists.configWarnings ?? [];
    this.degraded = lists.configDegraded ?? [];
    const toast = configToast(
      this.takeNew("warning", this.warnings),
      this.takeNew("error", this.degraded),
    );
    if (toast !== undefined) this.show(toast);
  }

  /** The entries not shown yet, which then count as shown. A left-out line is
   *  the same entry whatever its number, which differs between statuses. */
  private takeNew(tone: string, entries: readonly string[]): string[] {
    return entries.filter((entry) => {
      const key = `${tone}:${isNamed(entry) ? entry : "left out"}`;
      if (this.shown.has(key)) return false;
      this.shown.add(key);
      return true;
    });
  }

  /** Reads the lists from the reviewer's `status` RPC. True when applied; a
   *  failed call, or one whose connection was dropped, changes nothing. */
  async refresh(
    call: () => Promise<unknown>,
    signal: AbortSignal,
  ): Promise<boolean> {
    try {
      const status = asObjectLike(await call());
      if (status === undefined || signal.aborted) return false;
      const model = status.escalationReviewerModel;
      this.reviewer = typeof model === "string" ? model : undefined;
      this.update({
        configWarnings: strings(status.configWarnings),
        configDegraded: strings(status.configDegraded),
      });
      return true;
    } catch {
      return false;
    }
  }

  sidebar(): SidebarLine | undefined {
    return sidebarLine(this.warnings, this.degraded);
  }
}
