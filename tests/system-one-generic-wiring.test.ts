import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Plugin } from "@opencode/plugin";
import type { RuntimeContext } from "../src/adapters/opencode/types.ts";
import { createV1ReviewerBackend } from "../src/adapters/opencode/v1/backend-factory.ts";
import { V1ReviewerBackend } from "../src/adapters/opencode/v1/reviewer-backend.ts";
import { IsolatedReviewerDirectory } from "../src/adapters/opencode/v1/v1-isolated-directory.ts";
import { createV2ReviewerBackend } from "../src/adapters/opencode/v2/backend-factory.ts";
import type { V2HostApi } from "../src/adapters/opencode/v2/host-api.ts";
import { isolatedContext } from "../src/adapters/opencode/v2/isolated-contexts.ts";
import { V2ReviewerBackend } from "../src/adapters/opencode/v2/reviewer-backend.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import { loadConfig } from "./config-layer-fixtures.ts";
import { SK_CREDENTIAL_LONG } from "./fixtures/synthetic-secrets.ts";
import { config } from "./helpers.ts";
import {
  envelope,
  systemOneResponse,
} from "./system-one/system-one-fixtures.ts";

const KEY: string = SK_CREDENTIAL_LONG;
const PROVIDER = { providerID: "omniroute", modelIDs: ["decision-1"] };
const base: string = mkdtempSync(join(tmpdir(), "reviewer-wiring-test-"));
afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

interface Seen {
  authorization: string | null;
  path: string;
}
const requests: Seen[] = [];
let server: ReturnType<typeof Bun.serve>;
let gateway = "";
beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request: Request): Response => {
      requests.push({
        authorization: request.headers.get("authorization"),
        path: new URL(request.url).pathname,
      });
      return systemOneResponse("decision-1");
    },
  });
  gateway = `http://127.0.0.1:${server.port}`;
});
afterAll(() => {
  void server.stop(true);
});
afterEach(() => {
  requests.length = 0;
});

const genericConfig = (): ReviewerConfig =>
  config({ model: "omniroute/decision-1", systemOneProvider: PROVIDER });
const attempt = (): ReviewAttempt => new ReviewAttempt("generation", 60_000);

function homeListing(): string[] | undefined {
  const home = join(homedir(), ".local/share/opencode");
  return existsSync(home) ? readdirSync(home).sort() : undefined;
}

function v1Client(calls: unknown[]): RuntimeContext["client"] {
  const answer = async (options: unknown): Promise<unknown> => {
    calls.push(options);
    return {
      data: {
        providers: [
          {
            id: "omniroute",
            key: KEY,
            options: { baseURL: `${gateway}/v1` },
          },
        ],
      },
    };
  };
  return {
    config: { providers: answer, get: answer },
  } as unknown as RuntimeContext["client"];
}

describe("V1 wiring", () => {
  test("the resolver handed to the System One backend queries only the isolated directory", async () => {
    const homeBefore = homeListing();
    const calls: unknown[] = [];
    const ctx = {
      client: v1Client(calls),
      directory: "/workspace/project",
      worktree: "/workspace/project",
      reviewerDirectoryBase: join(base, "v1"),
    } as unknown as RuntimeContext;
    const backend = createV1ReviewerBackend(
      ctx,
      genericConfig(),
      () => {},
      () => {},
    );
    await backend.review(envelope(), attempt());
    const isolated = await new IsolatedReviewerDirectory(
      ctx,
      () => {},
    ).resolve();
    expect(isolated?.startsWith(base)).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls)
      expect((call as { query: { directory: string } }).query.directory).toBe(
        isolated as string,
      );
    expect(JSON.stringify(calls)).not.toContain("/workspace/project");
    expect(requests).toEqual([
      { authorization: `Bearer ${KEY}`, path: "/v1/systemone" },
    ]);
    expect(homeListing()).toEqual(homeBefore);
  });

  test("when isolation cannot be set up, the review fails into the reviewer-failure disposition and no request is made", async () => {
    const file = join(base, "not-a-directory");
    writeFileSync(file, "x");
    const calls: unknown[] = [];
    const backend = createV1ReviewerBackend(
      {
        client: v1Client(calls),
        directory: "/workspace/project",
        worktree: "/workspace/project",
        reviewerDirectoryBase: join(file, "child"),
      } as unknown as RuntimeContext,
      genericConfig(),
      () => {},
      () => {},
    );
    const result = await backend.review(envelope(), attempt());
    expect(result.kind).toBe("escalate");
    expect(result.reason).toContain("reviewer isolation unavailable");
    expect(calls).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  test("a built-in provider builds no host lookup", async () => {
    const calls: unknown[] = [];
    const saved = process.env.OPENCODE_API_KEY;
    delete process.env.OPENCODE_API_KEY;
    try {
      const backend = createV1ReviewerBackend(
        {
          client: v1Client(calls),
          directory: "/workspace/project",
          worktree: "/workspace/project",
          reviewerDirectoryBase: join(base, "v1-builtin"),
        } as unknown as RuntimeContext,
        config({ model: "opencode/jev-1.13-free" }),
        () => {},
        () => {},
      );
      await backend.review(envelope(), attempt());
    } finally {
      if (saved !== undefined) process.env.OPENCODE_API_KEY = saved;
    }
    expect(calls).toHaveLength(0);
  });

  test("a project permission-reviewer.jsonc cannot make the backend generic", () => {
    const loaded = loadConfig({
      global: { model: "omniroute/decision-1" },
      project: { systemOneProvider: PROVIDER },
    });
    expect(loaded.systemOneProvider).toBeUndefined();
    const backend = createV1ReviewerBackend(
      {
        client: v1Client([]),
        directory: "/workspace/project",
        worktree: "/workspace/project",
        reviewerDirectoryBase: join(base, "v1-project"),
      } as unknown as RuntimeContext,
      loaded,
      () => {},
      () => {},
    );
    expect(backend).toBeInstanceOf(V1ReviewerBackend);
  });
});

type Context = Parameters<Plugin.Plugin["setup"]>[0];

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

function v2Client(): {
  client: V2HostApi;
  directories: string[];
  providerCalls: unknown[];
} {
  const directories: string[] = [];
  const providerCalls: unknown[] = [];
  let activated = false;
  const client = {
    mcp: { list: async () => ({ data: [] }) },
    provider: {
      get: async (input: { location?: { directory?: string } }) => {
        providerCalls.push(input);
        return {
          location: { directory: input.location?.directory ?? "" },
          data: { settings: { apiKey: KEY, baseURL: `${gateway}/v1` } },
        };
      },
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
  return { client, directories, providerCalls };
}

describe("V2 wiring", () => {
  test("review passes a resolver bound to the client; every provider.get call carries the isolated location, and dispose releases it", async () => {
    const homeBefore = homeListing();
    const { client, directories, providerCalls } = v2Client();
    const backend = createV2ReviewerBackend(
      {} as Context,
      genericConfig(),
      join(base, "v2"),
    );
    await backend.review(envelope(), attempt(), client);
    const directory = directories[0] ?? "";
    expect(
      realpathSync.native(directory).startsWith(realpathSync.native(base)),
    ).toBe(true);
    expect(providerCalls).toEqual([
      { providerID: "omniroute", location: { directory } },
    ]);
    expect(requests).toEqual([
      { authorization: `Bearer ${KEY}`, path: "/v1/systemone" },
    ]);
    expect(isolatedContext(directory)).toBeDefined();
    await backend.dispose();
    expect(isolatedContext(directory)).toBeUndefined();
    expect(homeListing()).toEqual(homeBefore);
  });

  test("dispose releases the credential location even when the secondary fails to dispose, then rethrows", async () => {
    const { client, directories } = v2Client();
    const failing = spyOn(
      V2ReviewerBackend.prototype,
      "dispose",
    ).mockRejectedValue(new Error("secondary failed to dispose"));
    try {
      const backend = createV2ReviewerBackend(
        {} as Context,
        {
          ...genericConfig(),
          escalationReviewer: { model: "omniroute/chat-big" },
        } as ReviewerConfig,
        join(base, "v2-secondary"),
      );
      await backend.review(envelope(), attempt(), client);
      const directory = directories[0] ?? "";
      expect(isolatedContext(directory)).toBeDefined();
      await expect(backend.dispose()).rejects.toThrow(
        "secondary failed to dispose",
      );
      expect(isolatedContext(directory)).toBeUndefined();
    } finally {
      failing.mockRestore();
    }
  });

  test("a built-in provider opens no location and never touches the client", async () => {
    const saved = process.env.OPENCODE_API_KEY;
    delete process.env.OPENCODE_API_KEY;
    const backend = createV2ReviewerBackend(
      {} as Context,
      config({ model: "opencode/jev-1.13-free" }),
      join(base, "v2-builtin"),
    );
    try {
      await backend.review(envelope(), attempt(), {} as V2HostApi);
    } finally {
      await backend.dispose();
      if (saved !== undefined) process.env.OPENCODE_API_KEY = saved;
    }
    expect(existsSync(join(base, "v2-builtin"))).toBe(false);
  });
});
