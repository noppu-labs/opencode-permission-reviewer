// The PENDING_PERMISSION section: the pending command bounded by middle elision, and whether the action reached the prompt in full.

import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import {
  redactionHidesKeyText,
  redactionHidesPart,
  redactionHidesTail,
} from "../../../utils/redaction-hides-part.ts";
import { elideMiddle, stableJson } from "./prompt-budget.ts";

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
    (input as Record<string, unknown>).command === command
  ) {
    const rest = { ...(input as Record<string, unknown>) };
    delete rest.command;
    compact.toolInput = rest;
  }
  return {
    metadata: { ...compact, command: elideMiddle(command, max) },
    elided: command.length > max,
  };
}

/** The section serialized as `stableJson` does, before any redaction or
 *  truncation, so a private key split across strings can be seen whole. */
function rawJson(value: unknown): string {
  try {
    const seen = new WeakSet<object>();
    const text = JSON.stringify(
      value,
      (_key, item) => {
        if (typeof item === "bigint") return item.toString();
        if (typeof item === "object" && item !== null) {
          if (seen.has(item)) return "[Circular]";
          seen.add(item);
        }
        return item;
      },
      2,
    );
    return text ?? String(value);
  } catch {
    return String(value);
  }
}

/** Whether secret redaction hides part of the section from the reviewer:
 *  within one string or key, or across strings once the section is
 *  serialized (a header in one string and its key text in the next, or a
 *  value that `toJSON` produces). A section that cannot be read, such as one
 *  with a throwing getter, counts as hidden. */
function redactionHidesSection(section: unknown): boolean {
  try {
    if (redactionHidesPart(section)) return true;
    const raw = rawJson(section);
    return redactionHidesTail(raw) || redactionHidesKeyText(raw);
  } catch {
    return true;
  }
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
} {
  const { metadata, elided } = boundedPendingMetadata(
    request.metadata,
    config.maxPartChars,
  );
  const section = {
    permission: request.permission,
    patterns: request.patterns.map((pattern) =>
      typeof request.metadata.command === "string" &&
      pattern === request.metadata.command
        ? "<same as metadata.command>"
        : pattern,
    ),
    metadata,
    tool: request.tool,
  };
  const text = stableJson(section, config.maxPartChars * 2);
  const elidedOrTruncated = elided || text.includes('<truncated characters="');
  const redactionHidesAction = redactionHidesSection(section);
  return {
    text,
    actionEvidenceComplete: !elidedOrTruncated && !redactionHidesAction,
    elidedOrTruncated,
    redactionHidesAction,
  };
}
