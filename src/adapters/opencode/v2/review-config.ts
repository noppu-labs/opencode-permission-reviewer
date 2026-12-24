// The config one V2 review runs under, and its hash.
import { createHash } from "node:crypto";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { withBrakeForHost } from "../../../modules/config/models/config-emergency-brake.ts";
import { applyLive } from "../../../modules/config/models/live-keys.ts";
import type { ServerState } from "./server-state.ts";

/** `reviewBudgetMs(config)` stays consistent on the copy: the live budget, or
 *  the one derived from the live `timeoutMs` and the startup escalation
 *  timeout. */
export function reviewConfig(
  server: Pick<
    ServerState,
    "config" | "brakeSettings" | "liveSettings" | "canAskBrake"
  >,
): ReviewerConfig {
  return applyLive(
    withBrakeForHost(
      server.config,
      server.brakeSettings.current(),
      server.canAskBrake,
    ),
    server.liveSettings.current(),
  );
}

/** Hashes the config with sorted keys, so a config reached by a live edit and
 *  the same config loaded at startup hash alike whatever order their keys
 *  were added in. `configWarnings` is left out: it is only shown, never read
 *  by a decision, and can change with a live edit. */
export function reviewConfigHash(config: ReviewerConfig): string {
  const { configWarnings: _warnings, ...hashed } = config;
  return createHash("sha256")
    .update(
      JSON.stringify(hashed, (_key, value: unknown) =>
        typeof value === "object" && value !== null && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
            )
          : value,
      ),
    )
    .digest("hex");
}
