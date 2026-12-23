// A command as each host sends it, from its event through the evidence to the review engine.

import { expect, test } from "bun:test";
import { extractPermissionRequest } from "../src/adapters/opencode/event-normalizer.ts";
import { normalizeV2Permission } from "../src/adapters/opencode/v2/permission-codec.ts";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import { PROTECTED_CONFIG_REASON } from "../src/modules/review/services/protected-config.ts";
import { evaluateReview } from "../src/modules/review/services/review-engine.ts";
import { CURRENT } from "./evidence-assembly-fakes.ts";
import { assemble } from "./evidence-assembly-fixtures.ts";
import { decision } from "./helpers.ts";

const LOOP =
  'for f in ~/.config/opencode/opencode.json ~/.config/opencode/AGENTS.md; do [ -f "$f" ] && echo "=== $f" && sed -n \'1,160p\' "$f"; done';

function fromV1(command: string): PermissionRequest | undefined {
  return extractPermissionRequest({
    type: "permission.asked",
    properties: {
      id: "per_1",
      sessionID: CURRENT,
      permission: "bash",
      patterns: [command],
      always: ["sed *"],
      metadata: { command, description: "Print the config" },
    },
  });
}

function fromV2(command: string): PermissionRequest {
  return normalizeV2Permission(
    {
      action: "shell",
      sessionID: CURRENT,
      effect: "ask",
      resources: [command],
    },
    {
      reviewID: "review_1",
      generation: "generation",
      directory: "/repo",
      hostVersion: "2.0.22",
    },
    { command },
  ).request;
}

/** The reason the engine gives, with a reviewer that allows everything. */
async function reasonFor(pending: PermissionRequest): Promise<string> {
  const { envelope, config } = await assemble(pending);
  const result = await evaluateReview(pending, config, {
    active: () => true,
    auxiliarySession: () => false,
    collect: async () => envelope,
    review: async () => ({
      kind: "allow",
      reason: "reviewed",
      decision: decision("allow"),
      decisionSource: "llm-reviewer",
    }),
    observe: () => undefined,
  });
  return result.reason;
}

test.each([
  ["V1", fromV1],
  ["V2", fromV2],
] as const)(
  "%s: a loop that prints the config is reviewed, one that edits it goes to the user",
  async (_, from) => {
    const reads = from(LOOP);
    const writes = from(LOOP.replace("sed -n '1,160p'", "sed -i '1d'"));
    if (reads === undefined || writes === undefined)
      throw new Error("no request");
    expect(await reasonFor(reads)).toBe("reviewed");
    expect(await reasonFor(writes)).toStartWith(PROTECTED_CONFIG_REASON);
  },
);
