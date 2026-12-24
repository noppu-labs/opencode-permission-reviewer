import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setup } from "../src/adapters/opencode/v2/server.ts";
import { server } from "../src/index.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import {
  projectConfigPath,
  setGlobalConfigPathForTests,
} from "../src/modules/config/services/loader.ts";
import {
  previewSetting,
  writeSetting,
} from "../src/modules/config/services/settings-file.ts";
import { loadStartupConfig } from "../src/modules/config/services/startup-config.ts";
import { decodeUiStatus } from "../src/modules/status/models/ui-protocol.ts";
import { cliSandbox } from "./cli-run.ts";
import { defined, MockClient, request } from "./helpers.ts";
import { until } from "./poll-until.ts";
import { captureWarnings, tempDir } from "./trust-hardening/trust-fixtures.ts";
import { hostEventStream } from "./v2-host-event-stream.ts";
import {
  cleanUpV2ReviewFixtures,
  v2ReviewFixture,
} from "./v2-review-fixture.ts";
import { lifecycle } from "./v2-server-fixture.ts";

const { start } = lifecycle();
cleanUpV2ReviewFixtures();
const { fresh, cli, remove } = cliSandbox();

const MODLE =
  "global config: unknown setting modle has no effect; did you mean model?";
const MARKER = "zqxMarkerSetting";
const MARKED = `project config: unknown setting ${MARKER} has no effect`;

let directory: string;
let outside: string;
let globalPath: string;
let auditPath: string;
let printed: ReturnType<typeof captureWarnings>;

beforeEach(() => {
  directory = tempDir("setting-warnings-");
  mkdirSync(join(directory, ".opencode"));
  // A request in the directory of the global config goes to the user unreviewed.
  outside = tempDir("setting-warnings-global-");
  globalPath = join(outside, "global.jsonc");
  auditPath = join(outside, "audit.jsonl");
  setGlobalConfigPathForTests(globalPath);
  printed = captureWarnings();
});

afterEach(() => {
  printed.restore();
  setGlobalConfigPathForTests(undefined);
  rmSync(directory, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
  remove();
});

function writeGlobal(content: unknown): void {
  writeFileSync(globalPath, JSON.stringify(content));
}

function writeProject(content: unknown): void {
  writeFileSync(projectConfigPath(directory), JSON.stringify(content));
}

function manyUnknown(): Record<string, unknown> {
  return {
    [MARKER]: 1,
    ...Object.fromEntries(
      Array.from({ length: 999 }, (_, index) => [`x${index}`, 1]),
    ),
  };
}

const THREE_LINES: string[] = [
  MARKED,
  "project config: unknown setting (name not shown) has no effect",
  "project config: 998 more settings are unknown or not valid",
];

interface V1Review {
  client: MockClient;
  record: Record<string, unknown>;
  /** The config warnings of each status sent to the TUI. */
  statuses: (string[] | undefined)[];
  /** Everything else sent to the host, the permission reply among it. */
  replies: unknown[];
}

/** Starts the V1 server on the test's files and reviews one permission. */
async function reviewOnV1(): Promise<V1Review> {
  const client = new MockClient();
  const statuses: V1Review["statuses"] = [];
  const replies: unknown[] = [];
  const post = async (options: {
    body?: { properties?: { command?: string } };
  }): Promise<{ data: boolean }> => {
    const status = decodeUiStatus(options.body?.properties?.command ?? "");
    if (status === undefined) replies.push(options);
    else statuses.push(status.configWarnings);
    return { data: true };
  };
  const hooks = await server(
    {
      client: {
        session: client.session,
        tool: client.tool,
        mcp: client.mcp,
        _client: { post },
      },
      directory,
      worktree: directory,
    } as never,
    {},
  );
  await hooks.event?.({
    event: { type: "permission.asked", properties: request() } as never,
  });
  await until(
    async () =>
      existsSync(auditPath) && readFileSync(auditPath, "utf8").endsWith("\n"),
    "audit record",
  );
  await hooks.dispose?.();
  return {
    client,
    statuses,
    replies,
    record: JSON.parse(readFileSync(auditPath, "utf8")),
  };
}

test("V1: a project file with a thousand unknown keys gives three lines everywhere, none in the prompt or the reply", async () => {
  writeGlobal({ model: "openai/x", auditPath });
  writeProject(manyUnknown());
  const { client, record, statuses, replies } = await reviewOnV1();
  expect(printed.warnings).toEqual(
    THREE_LINES.map((text) => `permission-reviewer: ${text}`),
  );
  expect(record.configWarnings).toEqual(THREE_LINES);
  expect(statuses.length).toBeGreaterThan(0);
  for (const shown of statuses) expect(shown).toEqual(THREE_LINES);
  expect(client.prompts).toHaveLength(1);
  expect(JSON.stringify([client.creates, client.prompts])).not.toContain(
    MARKER,
  );
  expect(replies).toHaveLength(1);
  expect(JSON.stringify(replies)).not.toContain(MARKER);
});

test("V1: the server start checks the global file", async () => {
  writeGlobal({ model: "openai/x", auditPath, modle: "x/y" });
  const { record } = await reviewOnV1();
  expect(record.configWarnings).toEqual([MODLE]);
});

function markedConfig(): ReviewerConfig {
  writeGlobal({ model: "fixture/reviewer", variant: "max" });
  writeProject(manyUnknown());
  const loaded = loadStartupConfig({}, directory, "unknown");
  expect(loaded.configWarnings).toEqual(THREE_LINES);
  return loaded;
}

test("V2: a project key name stays out of the reviewer prompt", async () => {
  const fixture = v2ReviewFixture(markedConfig());
  expect((await fixture.review()).kind).toBe("allow");
  expect(fixture.calls.map(([name]) => name)).toContain("session.prompt");
  expect(JSON.stringify(fixture.calls)).not.toContain(MARKER);
});

test("V2: a project key name reaches the status and the audit, not the reply to the agent", async () => {
  const { auditPath: _path, ...config } = markedConfig();
  const harness = await start({ config });
  const input = harness.input();
  await harness.evaluate(input);
  expect(input.effect).toBe("allow");
  expect(JSON.stringify(input)).not.toContain(MARKER);
  expect((await harness.rpc.status()).configWarnings).toEqual(THREE_LINES);
  let records: Record<string, unknown>[] = [];
  await until(async () => {
    records = await harness.records().catch(() => []);
    return records.length > 0;
  }, "audit record");
  expect(records[0]?.configWarnings).toEqual(THREE_LINES);
});

test("V2: the check runs at startup and not when a file is edited", async () => {
  writeGlobal({ modle: "x/y" });
  let status: (() => Promise<Record<string, unknown>>) | undefined;
  const registered = async (): Promise<{ dispose: () => Promise<void> }> => ({
    dispose: async (): Promise<void> => {},
  });
  const events = hostEventStream();
  const stop = await setup({
    app: { version: "2.0.22" },
    options: {},
    location: { directory, project: { directory } },
    rpc: {
      register: async (
        _definition: unknown,
        handlers: { status: typeof status },
      ) => {
        status = handlers.status;
        return { events: { emit: registered }, ...(await registered()) };
      },
    },
    tool: { hook: registered },
    permission: { hook: registered },
    session: { hook: registered },
    storage: {
      get: async () => undefined,
      set: async () => {},
      remove: async () => {},
      scan: async () => ({ entries: [] }),
    },
    event: { subscribe: events.subscribe },
  } as unknown as Parameters<typeof setup>[0]);
  try {
    const read = defined(status, "status handler");
    expect(printed.warnings).toEqual([`permission-reviewer: ${MODLE}`]);
    expect((await read()).configWarnings).toEqual([MODLE]);
    writeGlobal({ modle: "x/y", enforcmentMode: 1, debug: true });
    const later = new Date(Date.now() + 5000);
    utimesSync(globalPath, later, later);
    const edited = await read();
    expect(edited.settings).toMatchObject({ debug: true });
    expect(edited.configWarnings).toEqual([MODLE]);
    expect(printed.warnings).toHaveLength(1);
  } finally {
    events.end();
    await stop();
  }
});

test("doctor and config print-effective check the settings", async () => {
  const { home } = fresh();
  const global = join(home, ".config", "opencode");
  mkdirSync(global, { recursive: true });
  writeFileSync(
    join(global, "permission-reviewer.jsonc"),
    JSON.stringify({ modle: "x/y" }),
  );
  const [doctor, human, effective] = await Promise.all([
    cli(["doctor", "--json"]),
    cli(["doctor"]),
    cli(["config", "print-effective"]),
  ]);
  expect(JSON.parse(doctor.stdout).config.configWarnings).toEqual([MODLE]);
  expect(human.stderr).toContain(MODLE);
  expect(JSON.parse(effective.stdout).config.configWarnings).toEqual([MODLE]);
  expect(effective.stderr).toBe(`permission-reviewer: ${MODLE}\n`);
}, 20_000);

test("the settings menu keeps $schema and an unknown key, and says nothing more about them", async () => {
  const kept = '"$schema": "https://example.com/s.json",\n  "modle": "x/y"';
  writeFileSync(globalPath, `{\n  ${kept}\n}\n`);
  const edit = { kind: "set", key: "timeoutMs", value: 70_000 } as const;
  const preview = previewSetting(globalPath, edit);
  expect(JSON.stringify(preview)).not.toContain("unknown setting");
  const written = await writeSetting(globalPath, edit);
  expect(written.ok).toBe(true);
  expect(JSON.stringify(written)).not.toContain("unknown setting");
  const text = readFileSync(globalPath, "utf8");
  expect(text).toContain(kept);
  expect(text).toContain('"timeoutMs": 70000');
});
