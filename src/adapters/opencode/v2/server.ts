import { satisfies } from "semver";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { createBrakeSettingsSource } from "../../../modules/config/services/brake-settings-source.ts";
import { createLiveSettingsSource } from "../../../modules/config/services/live-settings-source.ts";
import {
  globalConfigPath,
  loadResolvedConfig,
  projectConfigPath,
} from "../../../modules/config/services/loader.ts";
import { loadStartupConfig } from "../../../modules/config/services/startup-config.ts";
import { withTimeout } from "../../../utils/with-timeout.ts";
import { SUPPORTED_V2_RANGE } from "../host-guard.ts";
import { createV2ReviewerBackend } from "./backend-factory.ts";
import { resolveV2Host } from "./connection.ts";
import { closeBrakeQuestions } from "./server-brake-events.ts";
import { registerToolHooks, watchHostEvents } from "./server-events.ts";
import { registerPermissionHook } from "./server-permission.ts";
import {
  type Context,
  createServerState,
  type ServerServices,
  type ServerState,
} from "./server-state.ts";
import { registerStatusRpc } from "./server-status.ts";

export async function setup(ctx: Context): Promise<() => Promise<void>> {
  return setupWithServices(ctx, {
    loadConfig: loadStartupConfig,
    connect: resolveV2Host,
    createBackend: createV2ReviewerBackend,
    brakeSettings: () => createBrakeSettingsSource(globalConfigPath()),
    liveSettings: (context: Context, startup: () => ReviewerConfig) => {
      const { directory } = context.location;
      return createLiveSettingsSource(
        () =>
          loadResolvedConfig(context.options, directory, "unknown", {
            printConfigWarnings: false,
          }),
        [
          { label: "global", path: globalConfigPath() },
          { label: "project", path: projectConfigPath(directory) },
        ],
        startup,
      );
    },
  });
}

/** Host effects are injectable without changing the plugin entry contract. */
export async function setupWithServices(
  ctx: Context,
  services: ServerServices,
): Promise<() => Promise<void>> {
  if (!satisfies(ctx.app.version, SUPPORTED_V2_RANGE))
    throw new Error(
      `Unsupported OpenCode V2 host ${ctx.app.version}; supported range is ${SUPPORTED_V2_RANGE}`,
    );
  const server = await registerStatusRpc(createServerState(ctx, services));
  await registerToolHooks(server);
  const eventTask = watchHostEvents(server);
  await registerPermissionHook(server);
  return () => shutdown(server, eventTask);
}

async function shutdown(
  state: ServerState,
  eventTask: Promise<void>,
): Promise<void> {
  if (state.cleanupStarted) return;
  state.cleanupStarted = true;
  state.disposed = true;
  state.subscription.abort();
  // Before the permission hook goes: it refuses a question still on its way.
  closeBrakeQuestions(state);
  await Promise.allSettled(
    [...state.brakeQuestions.values()].map(({ work }) => work),
  );
  await Promise.allSettled(
    state.registrations
      .splice(0)
      .reverse()
      .map((registration) =>
        Promise.resolve().then(() => registration.dispose()),
      ),
  );
  for (const { attempt } of state.requests.values()) attempt.close("cancelled");
  await Promise.allSettled(
    [...state.requests.values()].map((request) => request.work),
  );
  await withTimeout(Promise.allSettled([...state.notifications]), 2000).catch(
    (error) =>
      state.log(
        "Review notifications did not finish before shutdown",
        String(error),
      ),
  );
  await withTimeout(state.backend.dispose(), 12_000).catch((error) =>
    state.log("Reviewer shutdown cleanup timed out", String(error)),
  );
  await eventTask;
  state.tools.clear();
  state.statuses.clear();
}
