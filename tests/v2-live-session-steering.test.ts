// What a session change gets while the global config file is not usable: the
// reviewer's allow does not count, so the user decides and a no keeps it denied.
import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import { createLiveSettingsSource } from "../src/modules/config/services/live-settings-source.ts";
import {
  loadResolvedConfig,
  projectConfigPath,
  setGlobalConfigPathForTests,
} from "../src/modules/config/services/loader.ts";
import {
  answer,
  NOT_APPROVED,
  reviewable,
} from "./session-question-fixture.ts";
import { captureWarnings, tempDir } from "./trust-hardening/trust-fixtures.ts";
import { QuestionHost } from "./v2-brake-question-host.ts";
import { lifecycle, type ServerFixture } from "./v2-server-fixture.ts";

const { start } = lifecycle();

/** The model the fixture's session runs on. It reviews when a file sets no
 *  `model`. */
const MAIN_MODEL = "fixture/model-a";

/** The global file as a step leaves it. */
type FileStep =
  Record<string, unknown> | "malformed" | "unreadable" | "deleted";

const FILE_TEXT = { malformed: "{ nope" } as const;

function applyStep(path: string, step: FileStep): void {
  rmSync(path, { recursive: true, force: true });
  if (step === "unreadable") mkdirSync(path);
  else if (step !== "deleted")
    writeFileSync(
      path,
      typeof step === "string" ? FILE_TEXT[step] : JSON.stringify(step),
    );
}

/** How the request ends: approved on the spot, the plugin's own question, or
 *  an ordinary escalation the host puts to the user. */
type Outcome = "approved" | "question" | "ask";

interface Step {
  readonly file: FileStep;
  readonly outcome: Outcome;
}

interface Seen {
  readonly outcome: Outcome;
  readonly reviews: number;
  /** What the user is shown about the request. */
  readonly reason: string | undefined;
}

async function seenPerStep(steps: readonly Step[]): Promise<Seen[]> {
  const directory = tempDir("v2-live-steering-");
  const path = join(directory, "global.jsonc");
  const projectPath = projectConfigPath(directory);
  mkdirSync(dirname(projectPath));
  const { restore } = captureWarnings();
  setGlobalConfigPathForTests(path);
  try {
    applyStep(path, steps[0]?.file ?? "malformed");
    const load = (): ReviewerConfig => loadResolvedConfig({}, directory);
    const startup = load();
    const host = new QuestionHost();
    const harness: ServerFixture = host.attach(
      await start(
        host.options({
          config: startup,
          sessionModel: MAIN_MODEL,
          liveSettings: createLiveSettingsSource(
            load,
            [
              { label: "global", path },
              { label: "project", path: projectPath },
            ],
            () => startup,
          ),
        }),
      ),
    );
    const seen: Seen[] = [];
    for (const [index, { file, outcome }] of steps.entries()) {
      if (index > 0) applyStep(path, file);
      const asserted = host.asserted.length;
      const input = reviewable(harness, { effect: "allow" });
      const work = harness.evaluate(input);
      if (outcome === "approved") {
        await work;
        expect(input).toMatchObject({ effect: "allow" });
        expect(input.message).toBeUndefined();
        expect(host.asserted).toHaveLength(asserted);
        seen.push({ outcome, reviews: harness.reviews(), reason: undefined });
        continue;
      }
      if (outcome === "ask") {
        await work;
        expect(input).toMatchObject({ effect: "ask" });
        expect(host.asserted).toHaveLength(asserted);
        seen.push({
          outcome,
          reviews: harness.reviews(),
          reason: input.message,
        });
        continue;
      }
      const requestID = await host.opened();
      await host.delivered();
      const question = host.evaluated[asserted]?.message ?? "";
      expect(question).not.toBe("");
      // The request counts as refused while the question is open, and the
      // question repeats the reason.
      expect(input).toMatchObject({ effect: "deny" });
      expect(input.message?.startsWith(question.replace("…", ""))).toBe(true);
      await host.reply(answer(requestID, "reject"));
      await work;
      expect(input).toMatchObject({ effect: "deny", message: NOT_APPROVED });
      seen.push({ outcome, reviews: harness.reviews(), reason: question });
    }
    return seen;
  } finally {
    restore();
    setGlobalConfigPathForTests(undefined);
    rmSync(directory, { recursive: true, force: true });
  }
}

const NO_MODEL = "No model reviewed this request";
const DEGRADED = "Automatic approval is disabled";

for (const broken of ["malformed", "unreadable"] as const) {
  test(`a global file ${broken} at startup: the session change waits for the user without a review`, async () => {
    const [seen] = await seenPerStep([{ file: broken, outcome: "question" }]);
    expect(seen).toMatchObject({ reviews: 0 });
    expect(seen?.reason).toContain(NO_MODEL);
    expect(seen?.reason).toContain(
      broken === "malformed"
        ? "global config file is malformed"
        : "global config file exists but could not be read",
    );
  });

  test(`a global file that turns ${broken} while running: the approved request now waits for the user`, async () => {
    const [fine, brokenNow] = await seenPerStep([
      { file: {}, outcome: "approved" },
      { file: broken, outcome: "question" },
    ]);
    expect(fine).toMatchObject({ outcome: "approved", reviews: 1 });
    expect(brokenNow).toMatchObject({ outcome: "question", reviews: 1 });
    expect(brokenNow?.reason).toContain(NO_MODEL);
  });
}

test("a global file deleted while running: the approved request now waits for the user", async () => {
  const [fine, lost] = await seenPerStep([
    { file: {}, outcome: "approved" },
    { file: "deleted", outcome: "question" },
  ]);
  expect(fine).toMatchObject({ outcome: "approved", reviews: 1 });
  expect(lost).toMatchObject({ outcome: "question", reviews: 2 });
  expect(lost?.reason).toContain(DEGRADED);
});

test("a permissive global file that turns malformed while running waits for the user", async () => {
  const [fine, brokenNow] = await seenPerStep([
    { file: { sessionSteeringStrictness: "permissive" }, outcome: "approved" },
    { file: "malformed", outcome: "ask" },
  ]);
  expect(fine).toMatchObject({ outcome: "approved", reviews: 1 });
  expect(brokenNow).toMatchObject({ outcome: "ask", reviews: 1 });
  expect(brokenNow?.reason).toContain(NO_MODEL);
});
