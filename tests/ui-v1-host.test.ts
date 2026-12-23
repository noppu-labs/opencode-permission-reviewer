import { expect, test } from "bun:test";
import type { TuiPluginApi, TuiToast } from "@opencode-ai/plugin/tui";
import {
  createUiStatus,
  encodeUiStatus,
  type ReviewUiPhase,
} from "../src/modules/status/models/ui-protocol.ts";
import { ReviewUiState } from "../src/modules/status/services/ui-state.ts";
import { createV1Host } from "../src/ui/v1-host.ts";
import { request } from "./helpers.ts";

const OPTIONS = { model: "a/b", variant: "high", timeoutMs: 60_000 };

/** Applies a status on a host that, as V1 does, keeps only the last toast. */
function v1(): {
  apply: (phase: ReviewUiPhase, emittedAt: number) => void;
  onScreen: () => TuiToast | undefined;
} {
  let current: TuiToast | undefined;
  const api = {
    ui: {
      toast: (toast: TuiToast): void => {
        current = toast;
      },
    },
  } as unknown as TuiPluginApi;
  const host = createV1Host(api, new ReviewUiState(OPTIONS));
  return {
    apply: (phase: ReviewUiPhase, emittedAt: number): void => {
      const status = createUiStatus(request(), phase, {
        ...OPTIONS,
        emittedAt,
        configWarnings: ["project config: unknown setting foo has no effect"],
        configDegraded: ["global config model is invalid and was ignored"],
      });
      expect(host.apply(encodeUiStatus(status))).toBe(true);
    },
    onScreen: (): TuiToast | undefined => current,
  };
}

test("the degraded reason stays on screen when there are warnings too", () => {
  const { apply, onScreen } = v1();
  apply("reviewing", Date.now());
  expect(onScreen()).toMatchObject({
    variant: "error",
    message:
      "Automatic approval is disabled: global config model is invalid and was ignored.\nproject config: unknown setting foo has no effect",
  });
});

test("a request that needs the user stays on screen over the config toast of its status", () => {
  const { apply, onScreen } = v1();
  apply("manual", Date.now());
  expect(onScreen()?.title).toBe("Manual review required");
});
