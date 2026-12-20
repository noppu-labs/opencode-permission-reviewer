import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Plugin } from "@opencode/plugin";
import type { V2HostApi } from "../src/adapters/opencode/v2/host-api.ts";
import { createInProcessHost } from "../src/adapters/opencode/v2/in-process-host.ts";
import {
  forgetIsolatedContext,
  rememberIsolatedContext,
} from "../src/adapters/opencode/v2/isolated-contexts.ts";
import { DEFAULT_REVIEWER_BASE } from "../src/adapters/opencode/v2/isolated-location.ts";
import { createV2ProviderCredentials } from "../src/adapters/opencode/v2/v2-provider-credentials.ts";
import type {
  openReviewerLocation,
  ReviewerLocation,
} from "../src/adapters/opencode/v2/v2-review-location.ts";

type Context = Parameters<Plugin.Plugin["setup"]>[0];

const KEY: string = ["synthetic", "k", "123456789"].join("-");
const signal: AbortSignal = new AbortController().signal;
const base: string = mkdtempSync(join(tmpdir(), "reviewer-isolated-v2-test-"));
afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

const providerNotFound = { _tag: "ProviderNotFoundError" };
const locationNotFound = { _tag: "LocationNotFoundError" };
const noDelay = async (): Promise<void> => {};

interface Fixture {
  client: V2HostApi;
  gets: unknown[];
  opens: number;
  released: number;
  disposed: number;
  failOpens: number;
  open: typeof openReviewerLocation;
}

function fixture(
  get: (input: {
    providerID: string;
    location?: { directory?: string };
  }) => unknown,
  locationDirectory: string | ((opened: number) => string) = "/iso-1",
): Fixture {
  const state: Fixture = {
    gets: [],
    opens: 0,
    released: 0,
    disposed: 0,
    failOpens: 0,
    client: {
      provider: {
        get: async (input: {
          providerID: string;
          location?: { directory?: string };
        }) => {
          state.gets.push(input);
          const answer = get(input);
          if (answer instanceof Error || (answer as { _tag?: string })?._tag)
            throw answer;
          return answer;
        },
      },
    } as unknown as V2HostApi,
    open: (async (): Promise<ReviewerLocation> => {
      state.opens++;
      if (state.failOpens > 0) {
        state.failOpens--;
        throw new Error("open failed");
      }
      return {
        directory:
          typeof locationDirectory === "string"
            ? locationDirectory
            : locationDirectory(state.opens),
        dispose: async (): Promise<void> => {
          state.disposed++;
        },
        release: (): void => {
          state.released++;
        },
      };
    }) as typeof openReviewerLocation,
  };
  return state;
}

const answer = (
  directory: string,
  settings: unknown,
): { location: { directory: string }; data: { settings: unknown } } => ({
  location: { directory },
  data: { settings },
});

test("the lookup is made at the isolated location and returns key and URL from settings", async () => {
  const f = fixture(() =>
    answer("/iso-1", { apiKey: KEY, baseURL: "https://gw.example.com/v1" }),
  );
  const credentials = createV2ProviderCredentials({ open: f.open });
  const resolve = credentials.resolver(f.client);
  expect(await resolve("omniroute", signal)).toEqual({
    apiKey: KEY,
    baseURL: "https://gw.example.com/v1",
  });
  expect(f.gets).toEqual([
    { providerID: "omniroute", location: { directory: "/iso-1" } },
  ]);
  await credentials.dispose();
});

test("settings that are absent or empty resolve undefined", async () => {
  const f = fixture(() => ({
    location: { directory: "/iso-1" },
    data: {},
  }));
  const credentials = createV2ProviderCredentials({ open: f.open });
  expect(await credentials.resolver(f.client)("p", signal)).toBeUndefined();
  const g = fixture(() => answer("/iso-1", { apiKey: " ", baseURL: 5 }));
  const other = createV2ProviderCredentials({ open: g.open });
  expect(await other.resolver(g.client)("p", signal)).toBeUndefined();
});

test("a response for another location is refused", async () => {
  const f = fixture(() => answer("/elsewhere", { apiKey: KEY }));
  const credentials = createV2ProviderCredentials({ open: f.open });
  await expect(credentials.resolver(f.client)("p", signal)).rejects.toThrow(
    "Reviewer provider settings belong to another location",
  );
});

test("another spelling of the same directory is accepted", async () => {
  const real = realpathSync.native(base);
  const f = fixture(() => answer(real, { apiKey: KEY }), base);
  const credentials = createV2ProviderCredentials({ open: f.open });
  expect(await credentials.resolver(f.client)("p", signal)).toEqual({
    apiKey: KEY,
  });
});

test("provider not found resolves undefined after one retry; other errors propagate", async () => {
  const f = fixture(() => providerNotFound);
  const delays: number[] = [];
  const credentials = createV2ProviderCredentials({
    open: f.open,
    delay: async (ms: number) => {
      delays.push(ms);
    },
  });
  expect(await credentials.resolver(f.client)("p", signal)).toBeUndefined();
  expect(f.gets).toHaveLength(2);
  expect(delays).toEqual([250]);
  const g = fixture(() => new Error(`server exploded ${KEY}`));
  const other = createV2ProviderCredentials({ open: g.open, delay: noDelay });
  const failure = await other
    .resolver(g.client)("p", signal)
    .then(
      () => undefined,
      (error: unknown) => error as Error,
    );
  expect(failure?.message).toBe("System One host lookup failed: Error");
  expect(failure?.cause).toBeUndefined();
  expect(g.gets).toHaveLength(1);
});

test("a not-found on first boot is retried once and then answers", async () => {
  let calls = 0;
  const f = fixture(() =>
    ++calls === 1 ? providerNotFound : answer("/iso-1", { apiKey: KEY }),
  );
  const delays: number[] = [];
  const credentials = createV2ProviderCredentials({
    open: f.open,
    delay: async (ms: number) => {
      delays.push(ms);
    },
  });
  expect(await credentials.resolver(f.client)("p", signal)).toEqual({
    apiKey: KEY,
  });
  expect(f.gets).toHaveLength(2);
  expect(delays).toEqual([250]);
});

test("a missing location is isolation unavailable and is not asked again", async () => {
  const f = fixture(() => locationNotFound);
  const credentials = createV2ProviderCredentials({
    open: f.open,
    delay: noDelay,
  });
  await expect(credentials.resolver(f.client)("p", signal)).rejects.toThrow(
    "reviewer isolation unavailable",
  );
  expect(f.gets).toHaveLength(1);
  expect(f.released).toBe(1);
  // The dead location is not reused: the next review opens another.
  await expect(credentials.resolver(f.client)("p", signal)).rejects.toThrow(
    "reviewer isolation unavailable",
  );
  expect(f.opens).toBe(2);
});

test("a cancelled review makes no host call", async () => {
  const f = fixture(() => answer("/iso-1", { apiKey: KEY }));
  const credentials = createV2ProviderCredentials({ open: f.open });
  const controller = new AbortController();
  controller.abort(new Error("Review cancelled"));
  await expect(
    credentials.resolver(f.client)("p", controller.signal),
  ).rejects.toThrow("Review cancelled");
  expect(f.gets).toHaveLength(0);
});

test("a location the in-process host reports as not active is discarded and reopened", async () => {
  let calls = 0;
  const f = fixture((input) =>
    ++calls === 1
      ? new Error("Reviewer isolated location is not active")
      : answer(input.location?.directory ?? "", { apiKey: KEY }),
  );
  const credentials = createV2ProviderCredentials({
    open: f.open,
    delay: noDelay,
  });
  const resolve = credentials.resolver(f.client);
  await expect(resolve("p", signal)).rejects.toThrow(
    "reviewer isolation unavailable",
  );
  expect(f.released).toBe(1);
  expect(await resolve("p", signal)).toEqual({ apiKey: KEY });
  expect(f.opens).toBe(2);
});

test("a late failure from an old location leaves a newer cached location alone", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((done) => {
    release = done;
  });
  const asked: string[] = [];
  const f = fixture(
    (input) => {
      const directory = input.location?.directory ?? "";
      asked.push(directory);
      // The first request (the late reader) fails only after a newer location is
      // open; the second fails at once.
      if (directory === "/iso-1")
        return asked.length === 1
          ? gate.then(() => Promise.reject(locationNotFound))
          : locationNotFound;
      return answer(directory, { apiKey: KEY });
    },
    (n) => `/iso-${n}`,
  );
  const credentials = createV2ProviderCredentials({
    open: f.open,
    delay: noDelay,
  });
  const resolve = credentials.resolver(f.client);
  const lateReader = resolve("p", signal).catch((error: unknown) => error);
  // Wait until the late reader holds the first location.
  while (asked.length < 1) await Bun.sleep(1);
  const early = resolve("p", signal).catch((error: unknown) => error);
  expect(String(await early)).toContain("reviewer isolation unavailable");
  expect(await resolve("p", signal)).toEqual({ apiKey: KEY });
  expect(f.opens).toBe(2);
  release();
  expect(String(await lateReader)).toContain("reviewer isolation unavailable");
  // The second location is still the cached one, and the first was released once.
  expect(await resolve("p", signal)).toEqual({ apiKey: KEY });
  expect(f.opens).toBe(2);
  await credentials.dispose();
  expect(f.released).toBe(2);
  expect(f.disposed).toBe(2);
});

test("the location is opened once and shared across reviews; a failed open is retried", async () => {
  const f = fixture(() => answer("/iso-1", { apiKey: KEY }));
  f.failOpens = 1;
  const credentials = createV2ProviderCredentials({ open: f.open });
  const resolve = credentials.resolver(f.client);
  await expect(resolve("p", signal)).rejects.toThrow("open failed");
  expect(await resolve("p", signal)).toEqual({ apiKey: KEY });
  expect(await resolve("p", signal)).toEqual({ apiKey: KEY });
  expect(f.opens).toBe(2);
  await credentials.dispose();
  expect(f.disposed).toBe(1);
  expect(f.released).toBe(1);
});

test("dispose waits for a lookup in flight, then releases the location", async () => {
  let finish: (value: unknown) => void = () => {};
  const f = fixture(() => new Promise((done) => (finish = done)) as unknown);
  const get = f.client.provider.get;
  f.client.provider.get = (async (input: never) =>
    new Promise((done) => {
      finish = done;
      void input;
    })) as unknown as typeof get;
  const credentials = createV2ProviderCredentials({ open: f.open });
  const lookup = credentials.resolver(f.client)("p", signal);
  while (f.opens === 0) await Bun.sleep(1);
  await Bun.sleep(5);
  let disposed = false;
  const disposing = credentials.dispose().then(() => {
    disposed = true;
  });
  await Bun.sleep(20);
  expect(disposed).toBe(false);
  expect(f.released).toBe(0);
  finish(answer("/iso-1", { apiKey: KEY }));
  expect(await lookup).toEqual({ apiKey: KEY });
  await disposing;
  expect(f.released).toBe(1);
  await expect(credentials.resolver(f.client)("p", signal)).rejects.toThrow(
    "shutting down",
  );
});

test("a lookup the host never settles is bounded by the caller's signal", async () => {
  const f = fixture(() => answer("/iso-1", {}));
  f.client.provider.get = (() =>
    new Promise(() => {})) as unknown as V2HostApi["provider"]["get"];
  const credentials = createV2ProviderCredentials({ open: f.open });
  const controller = new AbortController();
  const lookup = credentials.resolver(f.client)("p", controller.signal);
  setTimeout(() => controller.abort(new Error("timed out")), 20);
  await expect(lookup).rejects.toThrow("timed out");
});

test("the in-process host refuses provider.get without an active isolated location", async () => {
  const ctx = {
    location: { directory: "/workspace/operational" },
    provider: { get: async () => ({ never: true }) },
  } as unknown as Context;
  const host = createInProcessHost(ctx);
  await expect(host.provider.get({ providerID: "p" })).rejects.toThrow(
    "Reviewer host call requires the isolated location",
  );
  await expect(
    host.provider.get({ providerID: "p", location: {} }),
  ).rejects.toThrow("Reviewer host call requires the isolated location");
  await expect(
    host.provider.get({
      providerID: "p",
      location: { directory: join(base, "inactive") },
    }),
  ).rejects.toThrow("Reviewer isolated location is not active");
});

test("the in-process host asks the isolated context for the provider", async () => {
  const directory = join(base, "active");
  const asked: unknown[] = [];
  const isolated = {
    location: { directory },
    provider: {
      get: async (input: unknown) => {
        asked.push(input);
        return answer(directory, { apiKey: KEY });
      },
    },
  } as unknown as Context;
  rememberIsolatedContext(directory, isolated);
  try {
    const host = createInProcessHost({
      location: { directory: "/workspace/operational" },
    } as unknown as Context);
    const out: unknown = await host.provider.get({
      providerID: "p",
      location: { directory },
    });
    expect(out).toEqual(answer(directory, { apiKey: KEY }));
    expect(asked).toEqual([{ providerID: "p" }]);
  } finally {
    forgetIsolatedContext(directory);
  }
});

function bootstrapContext(directory: string): Context {
  return {
    location: { directory },
    mcp: {
      transform: async (
        callback: (editor: {
          list(): [string, unknown][];
          remove(name: string): void;
        }) => void,
      ) => {
        callback({ list: () => [], remove: (_name: string) => {} });
        return async (): Promise<void> => {};
      },
    },
  } as unknown as Context;
}

test("with a temp base the real activation opens under it, and nothing is created under the home directory", async () => {
  const homeBase = join(homedir(), DEFAULT_REVIEWER_BASE.replace(/^~\/?/, ""));
  const listing = (): string[] | undefined =>
    existsSync(homeBase) ? readdirSync(homeBase).sort() : undefined;
  const homeBefore = listing();
  let activated = false;
  const directories: string[] = [];
  const client = {
    mcp: { list: async () => ({ data: [] }) },
    provider: {
      get: async (input: { location?: { directory?: string } }) =>
        answer(input.location?.directory ?? "", { apiKey: KEY }),
    },
    plugin: {
      list: async (input?: { location?: { directory?: string } }) => {
        const directory = input?.location?.directory ?? "";
        directories.push(directory);
        if (!activated) {
          activated = true;
          const module = await import(
            pathToFileURL(join(directory, "index.js")).href
          );
          await module.default.setup(bootstrapContext(directory));
        }
        return {
          location: { directory },
          data: [
            {
              source: { type: "local", path: join(directory, "index.js") },
              state: { status: "active" },
            },
          ],
        };
      },
    },
  } as unknown as V2HostApi;
  const credentials = createV2ProviderCredentials({ locationBase: base });
  expect(await credentials.resolver(client)("p", signal)).toEqual({
    apiKey: KEY,
  });
  const directory = directories[0] ?? "";
  expect(
    realpathSync.native(directory).startsWith(realpathSync.native(base)),
  ).toBe(true);
  expect(existsSync(directory)).toBe(true);
  expect(directory.startsWith(homedir())).toBe(false);
  await credentials.dispose();
  expect(listing()).toEqual(homeBefore);
});
