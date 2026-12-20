import { expect, test } from "bun:test";
import { resolvePanelSettings } from "../src/modules/config/services/panel-settings.ts";
import { createReviewFeed } from "../src/ui/review-feed.ts";

type Feed = ReturnType<typeof createReviewFeed>;

function feedWith(
  status: () => Promise<unknown>,
  directory: string | null = "/workspace/fixture",
): Feed {
  const ctx = {
    location: directory === null ? undefined : { directory },
    ui: { toast: { show: (): void => {} } },
    client: {
      rpc: (): object => ({
        snapshot: (): Promise<never> => new Promise(() => {}),
        status,
        events: { subscribe: (): never => ({}) as never },
      }),
    },
  } as unknown as Parameters<typeof createReviewFeed>[0];
  return createReviewFeed(ctx, () => {});
}

test("panelSettings returns the settings the server reports", async () => {
  const reported = {
    ...resolvePanelSettings({}),
    enforcementMode: "enforce",
    escalationMode: "deny",
  } as const;
  const feed = feedWith(async () => ({ settings: reported }));
  expect(await feed.panelSettings()).toEqual(reported);
});

test("panelSettings is undefined for a status that reports only some of the settings", async () => {
  const feed = feedWith(async () => ({
    settings: { enforcementMode: "enforce" },
  }));
  expect(await feed.panelSettings()).toBeUndefined();
});

test("panelSettings is undefined when the server predates the field", async () => {
  expect(await feedWith(async () => ({})).panelSettings()).toBeUndefined();
  expect(await feedWith(async () => undefined).panelSettings()).toBeUndefined();
});

test("panelSettings is undefined for a malformed field", async () => {
  for (const settings of ["x", [], { enforcementMode: "strict" }, 3]) {
    expect(
      await feedWith(async () => ({ settings })).panelSettings(),
    ).toBeUndefined();
  }
});

test("panelSettings is undefined when the RPC throws or there is no directory", async () => {
  const failing = feedWith(async () => {
    throw new Error("down");
  });
  expect(await failing.panelSettings()).toBeUndefined();
  const none = feedWith(async () => ({ settings: {} }), null);
  expect(await none.panelSettings()).toBeUndefined();
});
