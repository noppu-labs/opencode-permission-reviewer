// The PENDING_PERMISSION section as it was before long commands were shown in full, built without the code under test.
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import {
  elideMiddle,
  stableJson,
} from "../src/modules/context/services/prompt-budget.ts";

export function usualSection(
  req: PermissionRequest,
  cfg: ReviewerConfig,
): { text: string; elided: boolean; truncated: boolean } {
  const metadata = req.metadata;
  const command = metadata.command;
  let shown = metadata;
  let elided = false;
  if (typeof command === "string") {
    const compact: Record<string, unknown> = { ...metadata };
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
    shown = {
      ...compact,
      command: elideMiddle(command, cfg.maxPartChars),
    };
    elided = command.length > cfg.maxPartChars;
  }
  const section = {
    permission: req.permission,
    patterns: req.patterns.map((pattern) =>
      typeof command === "string" && pattern === command
        ? "<same as metadata.command>"
        : pattern,
    ),
    metadata: shown,
    tool: req.tool,
  };
  const text = stableJson(section, cfg.maxPartChars * 2);
  return {
    text,
    elided,
    truncated: text.includes('<truncated characters="'),
  };
}
