import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Plugin } from "@opencode/plugin";
import type { V2HostApi } from "../src/adapters/opencode/v2/host-api.ts";
import { createInProcessHost } from "../src/adapters/opencode/v2/in-process-host.ts";
import {
  forgetIsolatedContext,
  isolatedContext,
  rememberIsolatedContext,
} from "../src/adapters/opencode/v2/isolated-contexts.ts";
import { openReviewerLocation } from "../src/adapters/opencode/v2/v2-review-location.ts";
import { formatFailureReason } from "../src/modules/decision/failure-reason.ts";
import { failureKind } from "../src/modules/status/models/failure-kind.ts";

type Context = Parameters<Plugin.Plugin["setup"]>[0];

const HOST_LOCATION = "/workspace/operational";
const reviewerBase = mkdtempSync(join(tmpdir(), "reviewer-isolated-v2-test-"));
afterAll(() => {
  rmSync(reviewerBase, { recursive: true, force: true });
});

test("isolated contexts canonicalize both spellings of a temp directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "opencode-reviewer-test-"));
  try {
    const canonical = realpathSync.native(directory);
    const ctx = { location: { directory } } as unknown as Context;
    rememberIsolatedContext(directory, ctx);
    expect(isolatedContext(directory)).toBe(ctx);
    expect(isolatedContext(canonical)).toBe(ctx);
    forgetIsolatedContext(canonical);
    expect(isolatedContext(directory)).toBeUndefined();
    rememberIsolatedContext(canonical, ctx);
    expect(isolatedContext(directory)).toBe(ctx);
    forgetIsolatedContext(directory);
    expect(isolatedContext(canonical)).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("isolated contexts fall back to resolved paths when realpath fails", () => {
  const directory = join(tmpdir(), "opencode-reviewer-missing");
  const ctx = { location: { directory } } as unknown as Context;
  rememberIsolatedContext(directory, ctx);
  expect(isolatedContext(directory)).toBe(ctx);
  forgetIsolatedContext(directory);
  expect(isolatedContext(directory)).toBeUndefined();
});

function recordingHost(): {
  host: V2HostApi;
  calls: Array<{ name: string; input: unknown; options: unknown }>;
} {
  const calls: Array<{ name: string; input: unknown; options: unknown }> = [];
  const record =
    (name: string) =>
    async (
      input: unknown,
      options?: unknown,
    ): Promise<{ forwarded: string }> => {
      calls.push({ name, input, options });
      return { forwarded: name };
    };
  const ctx = {
    location: { directory: HOST_LOCATION },
    session: {
      create: record("session.create"),
      get: record("session.get"),
      context: record("session.context"),
      prompt: record("session.prompt"),
      wait: record("session.wait"),
      interrupt: record("session.interrupt"),
      remove: record("session.remove"),
    },
    mcp: { list: record("mcp.list") },
    model: {
      list: async () => ({ location: { directory: HOST_LOCATION }, data: [] }),
    },
    plugin: {
      list: async () => ({ location: { directory: HOST_LOCATION }, data: [] }),
    },
  } as unknown as Context;
  return { host: createInProcessHost(ctx), calls };
}

test("in-process host forwards session methods and mcp.list unchanged", async () => {
  const { host, calls } = recordingHost();
  const createInput = { location: { directory: "/workspace" }, options: {} };
  const getInput = { sessionID: "ses_1" };
  const contextInput = { sessionID: "ses_1" };
  const promptInput = {
    sessionID: "ses_1",
  } as unknown as Parameters<typeof host.session.prompt>[0];
  const waitInput = { sessionID: "ses_1" };
  const interruptInput = { sessionID: "ses_1" };
  const removeInput = { sessionID: "ses_1" };
  const createOut: unknown = await host.session.create(createInput);
  expect(createOut).toEqual({ forwarded: "session.create" });
  const getOut: unknown = await host.session.get(getInput);
  expect(getOut).toEqual({ forwarded: "session.get" });
  const contextOut: unknown = await host.session.context(contextInput);
  expect(contextOut).toEqual({ forwarded: "session.context" });
  const promptOut: unknown = await host.session.prompt(promptInput);
  expect(promptOut).toEqual({ forwarded: "session.prompt" });
  const waitOut: unknown = await host.session.wait(waitInput);
  expect(waitOut).toEqual({ forwarded: "session.wait" });
  const interruptOut: unknown = await host.session.interrupt(interruptInput);
  expect(interruptOut).toEqual({ forwarded: "session.interrupt" });
  const removeOut: unknown = await host.session.remove(removeInput);
  expect(removeOut).toEqual({ forwarded: "session.remove" });
  const mcpInput = { location: { directory: "/other" } };
  const mcpOut: unknown = await host.mcp.list(mcpInput);
  expect(mcpOut).toEqual({ forwarded: "mcp.list" });
  expect(calls).toEqual([
    { name: "session.create", input: createInput, options: undefined },
    { name: "session.get", input: getInput, options: undefined },
    { name: "session.context", input: contextInput, options: undefined },
    { name: "session.prompt", input: promptInput, options: undefined },
    { name: "session.wait", input: waitInput, options: undefined },
    { name: "session.interrupt", input: interruptInput, options: undefined },
    { name: "session.remove", input: removeInput, options: undefined },
    { name: "mcp.list", input: mcpInput, options: undefined },
  ]);
});

test("in-process host passes the options of cancellable calls on", async () => {
  const { host, calls } = recordingHost();
  const options = { signal: new AbortController().signal };
  const createInput = { location: { directory: "/workspace" }, options: {} };
  const getInput = { sessionID: "ses_1" };
  const contextInput = { sessionID: "ses_1" };
  const promptInput = {
    sessionID: "ses_1",
  } as unknown as Parameters<typeof host.session.prompt>[0];
  const waitInput = { sessionID: "ses_1" };
  const interruptInput = { sessionID: "ses_1" };
  const removeInput = { sessionID: "ses_1" };
  const mcpInput = { location: { directory: "/other" } };
  await host.session.create(createInput, options);
  await host.session.get(getInput, options);
  await host.session.context(contextInput, options);
  await host.session.prompt(promptInput, options);
  await host.session.wait(waitInput, options);
  await host.session.interrupt(interruptInput, options);
  await host.session.remove(removeInput, options);
  await host.mcp.list(mcpInput, options);
  expect(calls).toEqual([
    { name: "session.create", input: createInput, options },
    { name: "session.get", input: getInput, options },
    { name: "session.context", input: contextInput, options },
    { name: "session.prompt", input: promptInput, options },
    { name: "session.wait", input: waitInput, options },
    { name: "session.interrupt", input: interruptInput, options: undefined },
    { name: "session.remove", input: removeInput, options: undefined },
    { name: "mcp.list", input: mcpInput, options },
  ]);
});

const never = (): Promise<never> => new Promise<never>(() => {});

type HostCall = {
  name: string;
  call: (
    host: V2HostApi,
    directory: string,
    options: { signal: AbortSignal },
  ) => Promise<unknown>;
};

const hostCall = (name: string): HostCall => ({
  name,
  call: (
    host: V2HostApi,
    directory: string,
    options: { signal: AbortSignal },
  ): Promise<unknown> => {
    switch (name) {
      case "session.create":
        return host.session.create(undefined, options);
      case "session.get":
        return host.session.get({ sessionID: "ses_1" }, options);
      case "session.context":
        return host.session.context({ sessionID: "ses_1" }, options);
      case "session.prompt":
        return host.session.prompt(
          {
            sessionID: "ses_1",
            text: "hello",
          } as Parameters<V2HostApi["session"]["prompt"]>[0],
          options,
        );
      case "session.wait":
        return host.session.wait({ sessionID: "ses_1" }, options);
      case "session.interrupt":
        return host.session.interrupt({ sessionID: "ses_1" }, options);
      case "session.remove":
        return host.session.remove({ sessionID: "ses_1" }, options);
      case "mcp.list":
        return host.mcp.list(undefined, options);
      case "model.list":
        return host.model.list({ location: { directory } }, options);
      case "provider.get":
        return host.provider.get(
          { providerID: "provider", location: { directory } },
          options,
        );
      case "plugin.list":
        return host.plugin.list({ location: { directory } }, options);
      default:
        throw new Error(`Unknown host call: ${name}`);
    }
  },
});

const HOST_CALLS: HostCall[] = [
  hostCall("session.create"),
  hostCall("session.get"),
  hostCall("session.context"),
  hostCall("session.prompt"),
  hostCall("session.wait"),
  hostCall("session.interrupt"),
  hostCall("session.remove"),
  hostCall("mcp.list"),
  hostCall("model.list"),
  hostCall("provider.get"),
  hostCall("plugin.list"),
];

test.each(HOST_CALLS)(
  "every in-process host call ends with its signal although the host never answers: $name",
  async ({ call }) => {
    const directory = await mkdtemp(join(tmpdir(), "opencode-reviewer-test-"));
    try {
      const isolated = {
        location: { directory },
        model: { list: never },
        provider: { get: never },
        plugin: { list: never },
      } as unknown as Context;
      rememberIsolatedContext(directory, isolated);
      const ctx = {
        location: { directory: HOST_LOCATION },
        session: {
          create: never,
          get: never,
          context: never,
          prompt: never,
          wait: never,
          interrupt: never,
          remove: never,
        },
        mcp: { list: never },
      } as unknown as Context;
      const host = createInProcessHost(ctx);
      const controller = new AbortController();
      const reason = new DOMException(
        "The operation timed out.",
        "TimeoutError",
      );
      const pending = call(host, directory, {
        signal: controller.signal,
      }).catch((error: unknown) => error);
      controller.abort(reason);
      expect(await pending).toBe(reason);
    } finally {
      forgetIsolatedContext(directory);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test("an in-process host call without a signal waits for the host", async () => {
  const { host } = recordingHost();
  const out: unknown = await host.session.get({ sessionID: "ses_1" });
  expect(out).toEqual({ forwarded: "session.get" });
});

test("in-process host model.list uses the isolated ctx's inventory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "opencode-reviewer-test-"));
  try {
    const models = [{ id: "model_a" }];
    const modelCalls: Array<unknown[]> = [];
    const isolated = {
      location: { directory },
      model: {
        list: async (...args: unknown[]) => {
          modelCalls.push(args);
          return { location: { directory }, data: models };
        },
      },
    } as unknown as Context;
    rememberIsolatedContext(directory, isolated);
    const { host } = recordingHost();
    const out: unknown = await host.model.list({
      location: { directory: realpathSync.native(directory) },
    });
    expect(out).toEqual({ location: { directory }, data: models });
    expect(modelCalls).toEqual([[]]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("in-process host model.list requires the isolated location", async () => {
  const { host } = recordingHost();
  await expect(host.model.list()).rejects.toThrow(
    "Reviewer host call requires the isolated location",
  );
  await expect(host.model.list({})).rejects.toThrow(
    "Reviewer host call requires the isolated location",
  );
});

test("in-process host model.list throws before the isolated ctx registers", async () => {
  const { host } = recordingHost();
  await expect(
    host.model.list({ location: { directory: "/nowhere" } }),
  ).rejects.toThrow("Reviewer isolated location is not active");
});

test("in-process host plugin.list resolves empty until the isolated ctx registers", async () => {
  const { host } = recordingHost();
  const out = await host.plugin.list({
    location: { directory: "/nowhere" },
  });
  expect(out).toEqual({ location: { directory: HOST_LOCATION }, data: [] });
});

test("in-process host plugin.list uses the isolated ctx's inventory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "opencode-reviewer-test-"));
  try {
    const plugins = [{ source: { type: "local", path: "/p" } }];
    const pluginCalls: Array<unknown[]> = [];
    const isolated = {
      location: { directory },
      plugin: {
        list: async (...args: unknown[]) => {
          pluginCalls.push(args);
          return { location: { directory }, data: plugins };
        },
      },
    } as unknown as Context;
    rememberIsolatedContext(directory, isolated);
    const { host } = recordingHost();
    const out: unknown = await host.plugin.list({
      location: { directory: realpathSync.native(directory) },
    });
    expect(out).toEqual({ location: { directory }, data: plugins });
    expect(pluginCalls).toEqual([[]]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("in-process host plugin.list requires the isolated location", async () => {
  const { host } = recordingHost();
  await expect(host.plugin.list()).rejects.toThrow(
    "Reviewer host call requires the isolated location",
  );
  await expect(host.plugin.list({})).rejects.toThrow(
    "Reviewer host call requires the isolated location",
  );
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
        callback({
          list: () => [],
          remove: (_name: string) => {},
        });
        return async (): Promise<void> => {};
      },
    },
  } as unknown as Context;
}

function isolationClient(
  drive: (directory: string) => Promise<void>,
  data: (directory: string) => object[],
): { client: V2HostApi; directories: string[] } {
  const directories: string[] = [];
  const client = {
    mcp: {
      list: async () => ({ data: [] }),
    },
    plugin: {
      list: async (input?: { location?: { directory?: string } }) => {
        const directory = input?.location?.directory ?? "";
        directories.push(directory);
        await drive(directory);
        return {
          location: { directory },
          data: data(directory),
        };
      },
    },
  } as unknown as V2HostApi;
  return { client, directories };
}

test("openReviewerLocation remembers the isolated ctx until release", async () => {
  let activated = false;
  let registered: Context | undefined;
  const { client, directories } = isolationClient(
    async (directory) => {
      if (activated) return;
      activated = true;
      const module = await import(
        pathToFileURL(join(directory, "index.js")).href
      );
      await module.default.setup(bootstrapContext(directory));
    },
    (directory) => [
      {
        source: { type: "local", path: join(directory, "index.js") },
        state: { status: "active" },
      },
    ],
  );
  const owner = {
    closing: () => false,
    register: async (ctx: Context) => {
      registered = ctx;
      return async (): Promise<void> => {};
    },
    signal: new AbortController().signal,
  };
  const location = await openReviewerLocation(client, owner, reviewerBase);
  const directory = directories[0];
  if (!directory)
    throw new Error("client never received an isolated directory");
  try {
    expect(isolatedContext(directory)).toBe(registered);
    expect(String(registered?.location.directory)).toBe(directory);
  } finally {
    location.release();
  }
  expect(isolatedContext(directory)).toBeUndefined();
});

test("openReviewerLocation forgets the isolated ctx when activation fails", async () => {
  let activated = false;
  const { client, directories } = isolationClient(
    async (directory) => {
      if (activated) return;
      activated = true;
      const module = await import(
        pathToFileURL(join(directory, "index.js")).href
      );
      await module.default.setup(bootstrapContext(directory));
    },
    (directory) => [
      {
        source: { type: "local", path: join(directory, "index.js") },
        state: { status: "failed", error: "Fixture activation failure" },
      },
    ],
  );
  const owner = {
    closing: () => false,
    register: async (_ctx: Context) => async (): Promise<void> => {},
    signal: new AbortController().signal,
  };
  await expect(
    openReviewerLocation(client, owner, reviewerBase),
  ).rejects.toThrow(
    "Reviewer isolation failed to activate: Fixture activation failure",
  );
  const directory = directories[0];
  if (!directory)
    throw new Error("client never received an isolated directory");
  expect(isolatedContext(directory)).toBeUndefined();
});

test("openReviewerLocation keeps a failed mount as the activation failure's cause", async () => {
  const { client } = isolationClient(
    async () => {},
    (directory) => [
      {
        source: { type: "local", path: join(directory, "index.js") },
        state: { status: "failed", error: "Fixture activation failure" },
      },
    ],
  );
  client.mcp = {
    list: async () => {
      throw new Error("mount failed");
    },
  };
  const owner = {
    closing: () => false,
    register: async (_ctx: Context) => async (): Promise<void> => {},
    signal: new AbortController().signal,
  };
  const failure = await openReviewerLocation(client, owner, reviewerBase).then(
    () => null,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(Error);
  expect(String((failure as Error).message)).toContain("failed to activate");
  expect((failure as { cause?: Error }).cause?.message).toBe("mount failed");
});

test("openReviewerLocation bounds a mount touch that never resolves by the owner signal", async () => {
  const client = {
    mcp: { list: () => new Promise<never>(() => {}) },
    plugin: { list: async () => ({ data: [] }) },
  } as unknown as V2HostApi;
  const controller = new AbortController();
  const owner = {
    closing: () => false,
    register: async (_ctx: Context) => async (): Promise<void> => {},
    signal: controller.signal,
  };
  const pending = openReviewerLocation(client, owner, reviewerBase);
  controller.abort(new Error("backend shutting down"));
  await expect(pending).rejects.toThrow("backend shutting down");
});

const SWITCHES = [
  "OPENCODE_CONFIG_PROJECT_DISABLE",
  "OPENCODE_DISABLE_PROJECT_CONFIG",
] as const;

/** The activation failure when the host never lists the isolation plugin. */
async function unloadedFailure(
  env: Partial<Record<(typeof SWITCHES)[number], string>>,
  mountError?: Error,
): Promise<Error> {
  const saved = SWITCHES.map((name) => [name, process.env[name]] as const);
  for (const name of SWITCHES) delete process.env[name];
  Object.assign(process.env, env);
  try {
    const { client } = isolationClient(
      async () => {},
      () => [],
    );
    if (mountError)
      client.mcp = {
        list: (): Promise<never> => Promise.reject(mountError),
      };
    const owner = {
      closing: (): boolean => false,
      register: async (_ctx: Context) => async (): Promise<void> => {},
      signal: new AbortController().signal,
    };
    const failure = await openReviewerLocation(
      client,
      owner,
      reviewerBase,
      20,
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    return failure as Error;
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("openReviewerLocation says the isolation plugin did not load when the wait times out", async () => {
  for (const env of [
    {},
    { OPENCODE_CONFIG_PROJECT_DISABLE: "0" },
    { OPENCODE_CONFIG_PROJECT_DISABLE: "false" },
    // OpenCode turns the switch on only for "1" and "true".
    { OPENCODE_CONFIG_PROJECT_DISABLE: "off" },
    { OPENCODE_CONFIG_PROJECT_DISABLE: "yes" },
    { OPENCODE_CONFIG_PROJECT_DISABLE: " 1" },
    // OpenCode reads the older name only when the newer one is unset.
    {
      OPENCODE_CONFIG_PROJECT_DISABLE: "false",
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    },
  ]) {
    const failure = await unloadedFailure(env);
    expect(failure.message).toBe(
      "OpenCode did not load the reviewer's isolation plugin in time",
    );
    expect((failure.cause as Error).name).toBe("TimeoutError");
    expect(
      failureKind(formatFailureReason("reviewer session call", failure)),
    ).toBe("timeout");
  }
});

test("openReviewerLocation keeps a failed mount as the cause when the isolation plugin never loads", async () => {
  const failure = await unloadedFailure({}, new Error("mount failed"));
  expect(failure.message).toBe(
    "OpenCode did not load the reviewer's isolation plugin in time",
  );
  expect((failure.cause as Error).message).toBe("mount failed");
});

test("openReviewerLocation names the switch that stops the isolation plugin from loading", async () => {
  for (const name of SWITCHES) {
    for (const value of ["1", "true", "TRUE"]) {
      const failure = await unloadedFailure({ [name]: value });
      expect(failure.message).toBe(
        `OpenCode did not load the reviewer's isolation plugin in time: ${name} is set, and it makes OpenCode ignore the config that loads this plugin. Unset it in the OpenCode server's environment and restart OpenCode`,
      );
    }
  }
});
