// The config one V2 review runs under: the startup config with the live
// settings and the current emergency brake applied, read once when the review
// starts, and its hash.
import { createHash } from "node:crypto";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { applyLive } from "../../../modules/config/models/live-keys.ts";
import type { ServerState } from "./server-state.ts";

/** `reviewBudgetMs(config)` stays consistent on the copy: the live budget or
 *  the one derived from the startup `timeoutMs` and escalation timeout. */
export function reviewConfig(
  server: Pick<ServerState, "config" | "brakeSettings" | "liveSettings">,
): ReviewerConfig {
  return applyLive(
    { ...server.config, emergencyBrake: server.brakeSettings.current() },
    server.liveSettings.current(),
  );
}

/** Hashes the config with sorted keys, so a config reached by a live edit and
 *  the same config loaded at startup hash alike whatever order their keys
 *  were added in. */
export function reviewConfigHash(config: ReviewerConfig): string {
  return createHash("sha256")
    .update(
      JSON.stringify(config, (_key, value: unknown) =>
        typeof value === "object" && value !== null && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
            )
          : value,
      ),
    )
    .digest("hex");
}
