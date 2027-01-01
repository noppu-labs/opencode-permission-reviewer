import type { ReviewUiStatus } from "../../src/modules/status/models/ui-protocol.ts";
import type { MockClient, runtime } from "../helpers.ts";

export function replyBody(value: unknown): Record<string, unknown> {
  return ((value as Record<string, unknown>).body ?? {}) as Record<
    string,
    unknown
  >;
}

export function manualReply(
  harness: ReturnType<typeof runtime>,
  requestID: string,
  reply: "once" | "reject",
): void {
  harness.runtime.handlePermissionReply({
    type: "permission.replied",
    properties: { sessionID: "ses_main", requestID, reply },
  });
}

export function phases(client: MockClient): ReviewUiStatus["phase"][] {
  return client.uiStatuses.map((status) => status.phase);
}

export type HeldCalls<R> = {
  resolvers: R[];
  held: (count: number) => Promise<void>;
};

/**
 * `held(count)` fails after 2 s, inside bun's 5 s test timeout, so a call that never arrives
 * fails with a message instead of a bare timeout.
 */
export function holdCalls<R>(
  what: string,
): HeldCalls<R> & { hold: (resolve: R) => void } {
  const resolvers: R[] = [];
  const waiters = new Set<() => void>();
  const hold = (resolve: R): void => {
    resolvers.push(resolve);
    for (const wake of waiters) wake();
  };
  const held = (count: number): Promise<void> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(wake);
        reject(
          new Error(
            `only ${resolvers.length} of ${count} ${what} reached the held call`,
          ),
        );
      }, 2000);
      const wake = (): void => {
        if (resolvers.length < count) return;
        waiters.delete(wake);
        clearTimeout(timer);
        resolve();
      };
      waiters.add(wake);
      wake();
    });
  return { resolvers, held, hold };
}

export function releaseAll<V>(
  resolvers: readonly ((value: V) => void)[],
  value: V,
): void {
  for (const resolve of resolvers) resolve(value);
}

export function longMessages(newest = "NEWEST_MESSAGE"): unknown[] {
  return [
    ...Array.from({ length: 8 }, (_, index) => ({
      info: { id: `a${index}`, role: "assistant" },
      parts: [{ type: "text", text: `old ${index} ${"x".repeat(5000)}` }],
    })),
    {
      info: { id: "newest", role: "assistant" },
      parts: [{ type: "text", text: newest }],
    },
  ];
}
