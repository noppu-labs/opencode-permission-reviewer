import type { CheckedCommand, CheckName, Outcome } from "./core.ts";
import { isRecord } from "./is-record.ts";
import type { ChildAnswer } from "./run-version.ts";

const OUTCOMES: Record<Outcome, true> = {
  refused: true,
  asked: true,
  "asked-after-yes": true,
  "left-to-reviewer": true,
};
const CHECK_NAMES: Record<CheckName, true> = {
  "brake-system": true,
  "brake-disk": true,
  "brake-credentials": true,
  "brake-limit": true,
  "config-check": true,
  "analysis-limit": true,
  "incomplete-command": true,
};

function isOutcome(value: unknown): value is Outcome {
  return typeof value === "string" && Object.hasOwn(OUTCOMES, value);
}

function isCheckName(value: unknown): value is CheckName {
  return typeof value === "string" && Object.hasOwn(CHECK_NAMES, value);
}

function isCheckedCommand(value: unknown): value is CheckedCommand {
  if (!isRecord(value) || !isOutcome(value.outcome)) return false;
  return Array.isArray(value.checks) && value.checks.every(isCheckName);
}

function isChildError(
  value: unknown,
): value is { id: string; message: string } {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.message === "string"
  );
}

export function isChildAnswer(value: unknown): value is ChildAnswer {
  return (
    isRecord(value) &&
    Array.isArray(value.results) &&
    value.results.every(isCheckedCommand) &&
    Array.isArray(value.errors) &&
    value.errors.every(isChildError)
  );
}
