import { expect, test } from "bun:test";
import { registerReviewerHooks } from "../src/adapters/opencode/v2/v2-review-hooks.ts";

type Context = Parameters<typeof registerReviewerHooks>[0];

test("the only HTTP hook is the request hook for OpenCode's openrouter provider", async () => {
  const hooks: Array<[string, unknown]> = [];
  const registered = async (): Promise<unknown> => ({
    dispose: async (): Promise<void> => {},
  });
  const ctx = {
    tool: { transform: registered, hook: registered },
    session: {
      hook: (
        name: string,
        _hook: unknown,
        options?: unknown,
      ): Promise<unknown> => {
        hooks.push([name, options]);
        return registered();
      },
    },
  } as unknown as Context;
  await registerReviewerHooks(ctx, new Map());
  expect(hooks.filter(([name]) => name.startsWith("http."))).toEqual([
    ["http.request", { providerID: "openrouter" }],
  ]);
});
