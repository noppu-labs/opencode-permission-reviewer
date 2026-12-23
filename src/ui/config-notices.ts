// The server's config warnings in the TUI: each distinct entry is part of one
// toast per TUI session, and a one-line sidebar summary stays while any
// remain. The same `status` read also names the server's reasoning reviewer.
import {
  leftOutCount,
  leftOutLine,
} from "../modules/status/services/ui-status-extras.ts";
import { asObjectLike } from "../utils/is-record.ts";
import { shortWarning } from "./short-warning.ts";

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

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];

/** Warnings past this many entries, reasons included, are only counted. Neither
 *  host limits a toast's text, but it stays for seconds and is at most 60
 *  columns wide. */
const MAX_TOAST_ENTRIES = 3;

const isNamed = (entry: string): boolean => leftOutCount(entry) === 0;

/** How many entries the lists stand for, those a status left out included. */
const entryCount = (entries: readonly string[]): number =>
  entries.reduce((sum, entry) => sum + (leftOutCount(entry) || 1), 0);

function disabledText(reasons: readonly string[]): string {
  const why = reasons.length === 0 ? "" : `: ${reasons.join("; ")}`;
  return `Automatic approval is disabled${why}.`;
}

/** One toast for all entries, because a host shows only the newest toast: every
 *  degraded reason, then the warnings. No dedupe here: `ConfigNotices.update`
 *  passes each entry once per session. */
export function configToast(
  warnings: readonly string[],
  degraded: readonly string[],
): ConfigToast | undefined {
  if (warnings.length + degraded.length === 0) return;
  const reasons = degraded.filter(isNamed);
  const named = warnings
    .filter(isNamed)
    .slice(0, Math.max(0, MAX_TOAST_ENTRIES - reasons.length));
  const leftOut = entryCount(warnings) - named.length;
  const isDegraded = degraded.length > 0;
  return {
    variant: isDegraded ? "error" : "warning",
    title: `Permission reviewer config${isDegraded ? " degraded" : ""}`,
    message: [
      ...(isDegraded ? [disabledText(reasons)] : []),
      ...degraded.filter((entry) => !isNamed(entry)),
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
  /** The most entries a list has stood for, by tone. */
  private readonly highest = new Map<string, number>();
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
   *  new only when its list stands for more entries than any before it: a long
   *  status cuts the same list shorter. */
  private takeNew(
    tone: ConfigToast["variant"],
    entries: readonly string[],
  ): string[] {
    const count = entryCount(entries);
    const highest = this.highest.get(tone) ?? 0;
    this.highest.set(tone, Math.max(highest, count));
    return entries.filter((entry) => {
      if (!isNamed(entry)) return count > highest;
      const key = `${tone}:${entry}`;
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
