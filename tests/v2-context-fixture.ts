import type { createV2ContextReader } from "../src/adapters/opencode/v2/context-reader.ts";

type V2Context = Parameters<typeof createV2ContextReader>[0];

export function v2(
  messages: unknown[],
  session: Record<string, unknown> = {},
  list?: (input: unknown) => unknown[],
): V2Context {
  return {
    session: {
      get: async (): Promise<Record<string, unknown>> => ({
        id: "session",
        location: { directory: "/workspace" },
        time: { created: 10 },
        ...session,
      }),
      context: async (): Promise<unknown[]> => messages,
    },
    ...(list
      ? {
          message: {
            list: async (input: unknown): Promise<{ data: unknown[] }> => ({
              data: list(input),
            }),
          },
        }
      : {}),
  } as unknown as V2Context;
}
