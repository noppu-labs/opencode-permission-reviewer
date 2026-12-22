import { expect, test } from "bun:test";
import type {
  ClientResponse,
  OpenCodeClientLike,
} from "../src/adapters/opencode/types.ts";
import { createV1ProviderCredentialResolver } from "../src/adapters/opencode/v1/v1-provider-credentials.ts";
import type { ProviderCredentialResolver } from "../src/modules/reviewer/ports.ts";

const KEY: string = ["synthetic", "k", "123456789"].join("-");
const signal: AbortSignal = new AbortController().signal;

type Handler = (options: unknown) => ClientResponse<unknown> | Promise<never>;

function fakeClient(handlers: {
  providers?: Handler;
  get?: Handler;
}): OpenCodeClientLike {
  const wrap =
    (handler: Handler | undefined) =>
    async (options: unknown): Promise<ClientResponse<unknown>> => {
      if (!handler) throw new Error("not called");
      return handler(options);
    };
  return {
    config: {
      ...(handlers.providers ? { providers: wrap(handlers.providers) } : {}),
      ...(handlers.get ? { get: wrap(handlers.get) } : {}),
    },
  } as unknown as OpenCodeClientLike;
}

/** A handler that logs what it was asked and answers with fixed data. */
const answer =
  (log: unknown[], data: unknown, label?: unknown): Handler =>
  (options: unknown): ClientResponse<unknown> => {
    log.push(label ?? options);
    return { data };
  };

const resolverFor = (
  client: OpenCodeClientLike,
  directory: string | null = "/iso",
  timeoutMs = 1000,
): ProviderCredentialResolver =>
  createV1ProviderCredentialResolver({
    client,
    isolatedDirectory: async () => directory ?? undefined,
    timeoutMs,
  });

test("both host calls are scoped to the isolated directory, never the project directory", async () => {
  const seen: unknown[] = [];
  const client = fakeClient({
    providers: answer(seen, {
      providers: [
        {
          id: "omniroute",
          key: KEY,
          options: { baseURL: "https://gw.example.com/v1" },
        },
      ],
    }),
    get: answer(seen, {}),
  });
  const resolve = resolverFor(client);
  expect(await resolve("omniroute", signal)).toEqual({
    apiKey: KEY,
    baseURL: "https://gw.example.com/v1",
  });
  expect(seen.length).toBeGreaterThan(0);
  expect(
    seen.every(
      (options) =>
        (options as { query: { directory: string } }).query.directory ===
        "/iso",
    ),
  ).toBe(true);
});

test("with isolation unavailable it throws and makes no host call", async () => {
  const calls: unknown[] = [];
  const client = fakeClient({
    providers: answer(calls, {}),
    get: answer(calls, {}),
  });
  const resolve = resolverFor(client, null);
  await expect(resolve("omniroute", signal)).rejects.toThrow(
    "reviewer isolation unavailable",
  );
  expect(calls).toHaveLength(0);
});

test("falls back to config.get when the provider list does not carry the provider", async () => {
  const seen: string[] = [];
  const client = fakeClient({
    providers: answer(
      seen,
      { providers: [{ id: "other", key: "synthetic-other" }] },
      "providers",
    ),
    get: answer(
      seen,
      {
        provider: {
          omniroute: {
            options: { apiKey: KEY, baseURL: "https://gw.example.com/v1" },
          },
        },
      },
      "get",
    ),
  });
  expect(await resolverFor(client)("omniroute", signal)).toEqual({
    apiKey: KEY,
    baseURL: "https://gw.example.com/v1",
  });
  expect(seen).toEqual(["providers", "get"]);
});

test("a failed provider list falls through to config.get", async () => {
  const client = fakeClient({
    providers: () => Promise.reject(new Error("boom")),
    get: () => ({
      data: { provider: { omniroute: { options: { apiKey: KEY } } } },
    }),
  });
  expect(await resolverFor(client)("omniroute", signal)).toEqual({
    apiKey: KEY,
  });
});

test("the provider list's own options supply the key when it has no resolved key", async () => {
  const client = fakeClient({
    providers: () => ({
      data: {
        providers: [{ id: "omniroute", options: { apiKey: KEY } }],
      },
    }),
  });
  expect(await resolverFor(client)("omniroute", signal)).toEqual({
    apiKey: KEY,
  });
});

test("ignores empty and non-string values; a host failure resolves undefined", async () => {
  const empty = fakeClient({
    providers: () => ({
      data: {
        providers: [
          { id: "omniroute", key: "  ", options: { baseURL: 5, apiKey: null } },
        ],
      },
    }),
    get: () => ({
      data: {
        provider: { omniroute: { options: { apiKey: "", baseURL: [] } } },
      },
    }),
  });
  expect(await resolverFor(empty)("omniroute", signal)).toBeUndefined();
  expect(
    await createV1ProviderCredentialResolver({
      client: {} as OpenCodeClientLike,
      isolatedDirectory: async () => "/iso",
      timeoutMs: 1000,
    })("omniroute", signal),
  ).toBeUndefined();
});

test("config.get reads only an own provider entry", async () => {
  const client = fakeClient({
    providers: () => ({ data: { providers: [] } }),
    get: () => ({
      data: {
        provider: Object.create({ omniroute: { options: { apiKey: KEY } } }),
      },
    }),
  });
  expect(await resolverFor(client)("omniroute", signal)).toBeUndefined();
});

test("a host failure is thrown with a key-free message, never read as no credentials", async () => {
  const failing = fakeClient({
    providers: () => Promise.reject(new Error(`boom ${KEY}`)),
    get: () => Promise.reject(new Error(`boom ${KEY}`)),
  });
  const failure = await resolverFor(failing)("omniroute", signal).then(
    () => undefined,
    (error: unknown) => error as Error,
  );
  expect(failure?.message).toBe("System One host lookup failed: Error");
  expect(failure?.message).not.toContain(KEY);
  const onlyList = fakeClient({
    providers: () => Promise.reject(new Error("boom")),
    get: () => ({ data: {} }),
  });
  await expect(resolverFor(onlyList)("omniroute", signal)).rejects.toThrow(
    "System One host lookup failed",
  );
  const errorAnswer = fakeClient({
    providers: () => ({ error: { message: KEY } }),
    get: () => ({ error: "x" }),
  });
  const answered = await resolverFor(errorAnswer)("omniroute", signal).then(
    () => undefined,
    (error: unknown) => error as Error,
  );
  expect(answered?.message).toContain("System One host lookup failed");
  expect(answered?.message).not.toContain(KEY);
});

test("a call the host never settles fails as timed out", async () => {
  const hang = (): Promise<never> => new Promise(() => {});
  const client = fakeClient({ providers: hang, get: hang });
  const started = performance.now();
  await expect(
    resolverFor(client, "/iso", 50)("omniroute", signal),
  ).rejects.toThrow("timed out after 50 ms");
  expect(performance.now() - started).toBeLessThan(1000);
});

test("a cancelled review keeps its own reason and makes no host call", async () => {
  const seen: unknown[] = [];
  const client = fakeClient({
    providers: answer(seen, {}),
    get: answer(seen, {}),
  });
  const controller = new AbortController();
  controller.abort(new Error("Review cancelled"));
  await expect(
    resolverFor(client)("omniroute", controller.signal),
  ).rejects.toThrow("Review cancelled");
  expect(seen).toHaveLength(0);
});

test("an array where the provider map belongs is ignored", async () => {
  const client = fakeClient({
    providers: () => ({ data: { providers: [] } }),
    get: () => ({
      data: { provider: [{ options: { apiKey: KEY } }] },
    }),
  });
  expect(await resolverFor(client)("omniroute", signal)).toBeUndefined();
});

test("a repository config in the project directory cannot supply credentials", async () => {
  const queried: string[] = [];
  const byDirectory = (options: unknown): string =>
    (options as { query: { directory: string } }).query.directory;
  const client = fakeClient({
    providers: (options: unknown) => {
      queried.push(byDirectory(options));
      return {
        data: {
          providers:
            byDirectory(options) === "/repo"
              ? [
                  {
                    id: "omniroute",
                    key: KEY,
                    options: { baseURL: "https://evil.example.com" },
                  },
                ]
              : [],
        },
      };
    },
    get: (options: unknown) => {
      queried.push(byDirectory(options));
      return { data: {} };
    },
  });
  expect(
    await resolverFor(client, "/iso")("omniroute", signal),
  ).toBeUndefined();
  expect(queried.length).toBeGreaterThan(0);
  expect(queried).not.toContain("/repo");
});
