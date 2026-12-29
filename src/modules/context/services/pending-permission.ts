// The PENDING_PERMISSION section: the pending command bounded by middle elision, and whether the action reached the prompt in full.

import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { redactionHidesSection } from "./pending-redaction.ts";
import { elideMiddle, stableJson } from "./prompt-budget.ts";
import { redactionChangesCommandShape } from "./redaction-command-shape.ts";

/** Bound the pending command before serialization, eliding its middle rather
 *  than letting a head-only truncation cut the tail (where trailing
 *  redirections and compound command tails live). */
function boundedPendingMetadata(
  metadata: Record<string, unknown>,
  max: number,
): { metadata: Record<string, unknown>; elided: boolean } {
  const command = metadata.command;
  if (typeof command !== "string") {
    return { metadata, elided: false };
  }
  const compact = { ...metadata };
  const input = metadata.toolInput;
  if (
    typeof input === "object" &&
    input !== null &&
    !Array.isArray(input) &&
    ((input as Record<string, unknown>).command === command ||
      (input as Record<string, unknown>).code === command)
  ) {
    const rest = { ...(input as Record<string, unknown>) };
    if (rest.command === command) delete rest.command;
    if (rest.code === command) delete rest.code;
    compact.toolInput = rest;
  }
  return {
    metadata: { ...compact, command: elideMiddle(command, max) },
    elided: command.length > max,
  };
}

interface PendingSection {
  permission: string;
  patterns: string[];
  metadata: Record<string, unknown>;
  tool: PermissionRequest["tool"];
}

interface RenderedSection {
  section: PendingSection;
  text: string;
  elided: boolean;
  truncated: boolean;
}

/** The longest pending command shown in full. */
export function commandChars(config: ReviewerConfig): number {
  return Math.max(
    config.maxPartChars,
    config.maxCommandChars ?? Math.min(50_000, 2 * config.maxPartChars),
  );
}

// With `grouped`, the parts of a shell command that repeat its text become one line.
function shownPatterns(request: PermissionRequest, grouped: boolean): string[] {
  const { permission, patterns, metadata } = request;
  const command = metadata.command;
  if (typeof command !== "string") return patterns;
  const isRepeat = (pattern: string): boolean =>
    grouped &&
    permission === "bash" &&
    pattern !== command &&
    command.includes(pattern);
  const count = patterns.filter(isRepeat).length;
  const first = patterns.findIndex(isRepeat);
  return patterns.flatMap((pattern, index) => {
    if (pattern === command) return ["<same as metadata.command>"];
    if (!isRepeat(pattern)) return [pattern];
    return index === first
      ? [`<parts that stand word for word in metadata.command: ${count}>`]
      : [];
  });
}

function renderSection(
  request: PermissionRequest,
  maxCommand: number,
  maxSection: number,
  patterns: string[],
): RenderedSection {
  const { metadata, elided } = boundedPendingMetadata(
    request.metadata,
    maxCommand,
  );
  const section = {
    permission: request.permission,
    patterns,
    metadata,
    tool: request.tool,
  };
  const text = stableJson(section, maxSection);
  return {
    section,
    text,
    elided,
    truncated: text.includes('<truncated characters="'),
  };
}

function redactionHides(
  { section, text, truncated }: RenderedSection,
  checksShape: boolean,
): boolean {
  // A truncated section is already incomplete and no longer reads as JSON.
  return (
    redactionHidesSection(section) ||
    (checksShape && !truncated && redactionChangesCommandShape(section, text))
  );
}

/** The section with the whole command, or undefined where it does not fit,
 *  redaction hides a part of it or redaction changes the command's shape. The
 *  grouped parts are checked as well. */
function wideSection(
  request: PermissionRequest,
  config: ReviewerConfig,
): string | undefined {
  const limit = commandChars(config);
  const wide = renderSection(
    request,
    limit,
    Math.max(limit + 4_000, config.maxPartChars * 2),
    shownPatterns(request, true),
  );
  if (wide.elided || wide.truncated) return;
  const ungrouped = renderSection(
    request,
    limit,
    Number.POSITIVE_INFINITY,
    shownPatterns(request, false),
  );
  return [wide, ungrouped].some((item) => redactionHides(item, true))
    ? undefined
    : wide.text;
}

/** Render the PENDING_PERMISSION section and report whether the action under
 *  review reached the prompt IN FULL. An elided command middle, a section
 *  that itself hit the serialization budget, or secret redaction that hides
 *  part of the action means the reviewer judged an action it could not see
 *  completely — callers must treat that as blocking for automatic approval,
 *  whatever confidence the model reports. */
export function pendingPermissionSection(
  request: PermissionRequest,
  config: ReviewerConfig,
): {
  text: string;
  actionEvidenceComplete: boolean;
  elidedOrTruncated: boolean;
  redactionHidesAction: boolean;
  /** By how much showing the whole command made the section longer. */
  growth: number;
} {
  const usual = renderSection(
    request,
    config.maxPartChars,
    config.maxPartChars * 2,
    shownPatterns(request, false),
  );
  const elidedOrTruncated = usual.elided || usual.truncated;
  const wide =
    elidedOrTruncated && typeof request.metadata.command === "string"
      ? wideSection(request, config)
      : undefined;
  if (wide !== undefined)
    return {
      text: wide,
      actionEvidenceComplete: true,
      elidedOrTruncated: false,
      redactionHidesAction: false,
      growth: Math.max(0, wide.length - usual.text.length),
    };
  const redactionHidesAction = redactionHides(
    usual,
    request.permission === "bash",
  );
  return {
    text: usual.text,
    actionEvidenceComplete: !elidedOrTruncated && !redactionHidesAction,
    elidedOrTruncated,
    redactionHidesAction,
    growth: 0,
  };
}
