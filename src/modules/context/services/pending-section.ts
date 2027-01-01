// How the PENDING_PERMISSION section is written: the command cut in its middle, and the parts that repeat it.

import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { elideMiddle, stableJson, truncateRedacted } from "./prompt-budget.ts";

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

export interface RenderedSection {
  section: PendingSection;
  text: string;
  elided: boolean;
  truncated: boolean;
}

// With `grouped`, the parts of a shell command that repeat its text become one line.
export function shownPatterns(
  request: PermissionRequest,
  grouped: boolean,
): string[] {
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

export function renderSection(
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
  const full = stableJson(section, Number.POSITIVE_INFINITY);
  const text = truncateRedacted(full, maxSection);
  return {
    section,
    text,
    elided,
    truncated:
      full.length > maxSection || text.includes('<truncated characters="'),
  };
}
