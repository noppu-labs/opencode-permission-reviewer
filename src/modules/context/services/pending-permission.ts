// The PENDING_PERMISSION section: the pending command bounded by middle elision, and whether the action reached the prompt in full.

import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import {
  hasPrivateKeyHeader,
  redactCredentialsAroundKeys,
  redactionHidesKeyText,
  redactionHidesPart,
  redactionHidesTail,
} from "../../../utils/redaction-hides-part.ts";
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

/** The section serialized as `stableJson` does, before any redaction or
 *  truncation, so a private key split across strings can be seen whole.
 *  `mapString` rewrites each string value first. Unlike `stableJson` it
 *  throws when the section cannot be serialized (a throwing getter or
 *  `toJSON`) instead of falling back to `String(value)`. */
function rawJson(
  value: unknown,
  mapString: (text: string) => string = (text: string): string => text,
): string {
  const seen = new WeakSet<object>();
  const text = JSON.stringify(
    value,
    (_key, item: unknown) => {
      if (typeof item === "bigint") return mapString(item.toString());
      if (typeof item === "string") return mapString(item);
      if (typeof item === "object" && item !== null) {
        if (seen.has(item)) return mapString("[Circular]");
        seen.add(item);
      }
      return item;
    },
    2,
  );
  return text ?? String(value);
}

function textHidesPart(text: string): boolean {
  return redactionHidesTail(text) || redactionHidesKeyText(text);
}

/** Whether secret redaction hides part of the section: within one string or
 *  key, or across strings once serialized (a header in one string and its key
 *  text in the next, or a `toJSON` value). The serialized text is checked as
 *  is and with each string's credentials redacted first, because a credential
 *  that shrinks to a marker can pull key-looking text or an end marker within
 *  reach of a header. A section that cannot be serialized counts as hidden. */
function redactionHidesSection(section: unknown): boolean {
  try {
    if (redactionHidesPart(section)) return true;
    const raw = rawJson(section);
    // The credential rules cannot create a header, so without one in the
    // raw text neither text hides anything.
    if (!hasPrivateKeyHeader(raw)) return false;
    if (textHidesPart(raw)) return true;
    const reduced = rawJson(section, redactCredentialsAroundKeys);
    return reduced !== raw && textHidesPart(reduced);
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
  // A truncated section is already incomplete and no longer reads as JSON.
  const truncated = text.includes('<truncated characters="');
  const elidedOrTruncated = elided || truncated;
  const redactionHidesAction =
    redactionHidesSection(section) ||
    (request.permission === "bash" &&
      !truncated &&
      redactionChangesCommandShape(section, text));
  return {
    text,
    actionEvidenceComplete: !elidedOrTruncated && !redactionHidesAction,
    elidedOrTruncated,
    redactionHidesAction,
  };
}
