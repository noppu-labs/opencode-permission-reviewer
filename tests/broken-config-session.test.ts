import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import {
  loadResolvedConfig,
  setGlobalConfigPathForTests,
} from "../src/modules/config/services/loader.ts";
import { request } from "./helpers.ts";
import {
  lastAudit,
  setup,
  A as V1_SESSION_MODEL,
} from "./runtime/runtime-session-model-fixture.ts";
import { captureWarnings, tempDir } from "./trust-hardening/trust-fixtures.ts";
import {
  A as V2_SESSION_MODEL,
  v2Harness,
} from "./v2-session-model-fixture.ts";

/** What one host did with a config loaded from a real global file. */
interface HostRun {
  result: ReviewExecutionResult;
  reviews: number;
  sessions: number;
  audit: object | undefined;
}

interface Host {
  name: string;
  /** The model of the session each request comes from. */
  sessionModel: string;
  run(loaded: ReviewerConfig): Promise<HostRun>;
}

const HOSTS: readonly Host[] = [
  {
    name: "OpenCode 2",
    sessionModel: V2_SESSION_MODEL,
    run: async (loaded: ReviewerConfig) => {
      const harness = v2Harness({
        config: loaded,
        sessions: { ses_main: { model: V2_SESSION_MODEL } },
      });
      const result = await harness.start();
      return {
        result,
        reviews: harness.prompts.length,
        sessions: harness.created.length,
        audit: harness.audits[0],
      };
    },
  },
  {
    name: "OpenCode 1",
    sessionModel: V1_SESSION_MODEL,
    run: async (loaded: ReviewerConfig) => {
      const { client, harness } = setup({
        overrides: loaded,
        sessions: { ses_main: { model: V1_SESSION_MODEL } },
      });
      const result = await harness.runtime.process(request());
      return {
        result,
        reviews: client.prompts.length,
        sessions: client.creates.length,
        audit: lastAudit(harness),
      };
    },
  },
];

/** The global file a row writes, or no file at all. */
type GlobalFile = "none" | "folder" | { text: string };

interface BrokenCase {
  name: string;
  file: GlobalFile;
  kind: ReviewExecutionResult["kind"];
}

const BROKEN: readonly BrokenCase[] = [
  {
    name: "an invalid model",
    file: { text: '{"model":"a/"}' },
    kind: "escalate",
  },
  { name: "a malformed file", file: { text: "{ nope" }, kind: "escalate" },
  { name: "an unreadable file", file: "folder", kind: "escalate" },
  {
    name: "an invalid model with escalationMode deny",
    file: { text: '{"model":"a/","escalationMode":"deny"}' },
    kind: "deny",
  },
];

function writeGlobalFile(directory: string, file: GlobalFile): string {
  const path = join(directory, "permission-reviewer.jsonc");
  if (file === "folder") mkdirSync(path);
  else if (file !== "none") writeFileSync(path, file.text);
  return path;
}

/** The config of a fresh global file, loaded for the whole of `run`. */
async function withGlobalFile<T>(
  file: GlobalFile,
  run: (loaded: ReviewerConfig) => Promise<T>,
): Promise<T> {
  const directory = tempDir("broken-config-session-");
  const path = writeGlobalFile(directory, file);
  const { restore } = captureWarnings();
  try {
    setGlobalConfigPathForTests(path);
    const loaded = loadResolvedConfig(undefined, undefined, "trusted", {
      printConfigWarnings: false,
    });
    return await run(loaded);
  } finally {
    restore();
    setGlobalConfigPathForTests(undefined);
    rmSync(directory, { recursive: true, force: true });
  }
}

const BROKEN_ROWS = HOSTS.flatMap((host) =>
  BROKEN.map((row) => ({ name: `${row.name} on ${host.name}`, host, row })),
);

test.each(BROKEN_ROWS)(
  "$name asks no model and records none",
  async ({ host, row }) => {
    const run = await withGlobalFile(row.file, (loaded) => host.run(loaded));
    expect(run.result.kind).toBe(row.kind);
    expect(run.result.reason).toContain("No model reviewed this request");
    expect(run.reviews).toBe(0);
    expect(run.sessions).toBe(0);
    expect(run.audit).toBeDefined();
    expect(run.audit).not.toHaveProperty("reviewerModel");
  },
);

test.each(HOSTS)(
  "$name: without a config file the session's model reviews",
  async (host) => {
    const run = await withGlobalFile("none", async (loaded) => {
      expect(loaded.model).toBe("session");
      expect(loaded.variant).toBe("default");
      return host.run(loaded);
    });
    expect(run.result.kind).toBe("allow");
    expect(run.reviews).toBe(1);
    expect(run.audit).toMatchObject({ reviewerModel: host.sessionModel });
  },
);
