// The PENDING_PERMISSION section: the pending command bounded by middle elision, and whether the action reached the prompt in full.

import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { redactionHidesSection } from "./pending-redaction.ts";
import {
  type RenderedSection,
  renderSection,
  shownPatterns,
} from "./pending-section.ts";
import { redactionChangesCommandShape } from "./redaction-command-shape.ts";

/** The longest pending command shown in full. */
export function commandChars(config: ReviewerConfig): number {
  return Math.max(
    config.maxPartChars,
    config.maxCommandChars ?? Math.min(50_000, 2 * config.maxPartChars),
  );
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

export interface PendingSectionResult {
  text: string;
  actionEvidenceComplete: boolean;
  elidedOrTruncated: boolean;
  redactionHidesAction: boolean;
  /** Whether the whole command is shown where the usual section would cut it. */
  wide: boolean;
  /** By how much showing the whole command made the section longer. */
  growth: number;
}

function renderUsual(
  request: PermissionRequest,
  config: ReviewerConfig,
): RenderedSection {
  return renderSection(
    request,
    config.maxPartChars,
    config.maxPartChars * 2,
    shownPatterns(request, false),
  );
}

/** The section that cuts a command over `maxPartChars`. */
export function usualPendingSection(
  request: PermissionRequest,
  config: ReviewerConfig,
  usual: RenderedSection = renderUsual(request, config),
): PendingSectionResult {
  const elidedOrTruncated = usual.elided || usual.truncated;
  const redactionHidesAction = redactionHides(
    usual,
    request.permission === "bash",
  );
  return {
    text: usual.text,
    actionEvidenceComplete: !elidedOrTruncated && !redactionHidesAction,
    elidedOrTruncated,
    redactionHidesAction,
    wide: false,
    growth: 0,
  };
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
): PendingSectionResult {
  const usual = renderUsual(request, config);
  const wide =
    (usual.elided || usual.truncated) &&
    typeof request.metadata.command === "string"
      ? wideSection(request, config)
      : undefined;
  if (wide === undefined) return usualPendingSection(request, config, usual);
  return {
    text: wide,
    actionEvidenceComplete: true,
    elidedOrTruncated: false,
    redactionHidesAction: false,
    wide: true,
    growth: Math.max(0, wide.length - usual.text.length),
  };
}
