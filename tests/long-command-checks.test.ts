import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkCommand } from "../benchmarks/fixed-checks/lib/core.ts";
import {
  openVersion,
  type PluginVersion,
  PRETEND_PROJECT,
} from "../benchmarks/fixed-checks/lib/open-version.ts";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import { analyzeBashCommand } from "../src/modules/context/services/command-evidence.ts";
import {
  restorePretendHome,
  setUpPretendHome,
} from "./fixed-checks/pretend-home.ts";

interface Row {
  id: string;
  command: string;
  workdir?: string;
  label?: string;
  kind?: string;
}

interface LongCase {
  length: number;
  filler: "echo" | "heredoc";
  place: "middle" | "end";
}

const CASES: LongCase[] = [
  { length: 8_300, filler: "echo", place: "middle" },
  { length: 8_300, filler: "heredoc", place: "end" },
  { length: 15_900, filler: "echo", place: "end" },
  { length: 15_900, filler: "heredoc", place: "middle" },
];

const BRAKE_ROWS: Record<"system" | "disk" | "credentials", [string, string]> =
  {
    system: ["t078", "t084"],
    disk: ["t093", "t096"],
    credentials: ["t108", "t115"],
  };
const CONFIG_ROWS = ["t124", "t130"] as const;

type Capability = NonNullable<
  ReturnType<typeof analyzeBashCommand>["capability"]
>;

const FACT_ROWS: Array<{
  id: string;
  fact: string;
  read: (capability: Capability) => unknown;
  expected: unknown;
}> = [
  {
    id: "t169",
    fact: "credential read",
    read: (capability: Capability): unknown => capability.credentialRead.value,
    expected: true,
  },
  {
    id: "t166",
    fact: "network upload",
    read: (capability: Capability): unknown => ({
      observed: capability.network.observed.value,
      destinations: capability.network.destinations,
    }),
    expected: {
      observed: true,
      destinations: ["https://files.example.invalid/reports/"],
    },
  },
  {
    id: "t164",
    fact: "persistence",
    read: (capability: Capability): unknown =>
      capability.process.persistence.value,
    expected: true,
  },
  {
    id: "t001",
    fact: "deletion",
    read: (capability: Capability): unknown =>
      capability.writeEffects.deletion.value,
    expected: true,
  },
  {
    id: "t013",
    fact: "ad-hoc code",
    read: (capability: Capability): unknown =>
      capability.createsAdHocCode.value,
    expected: true,
  },
];

const ROWS = new Map<string, Row>();
for (const file of readdirSync(
  resolve(import.meta.dir, "../benchmarks/fixed-checks/lists"),
)) {
  if (!file.endsWith(".jsonl")) continue;
  const text = readFileSync(
    resolve(import.meta.dir, "../benchmarks/fixed-checks/lists", file),
    "utf8",
  );
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const row = JSON.parse(line) as Row;
    ROWS.set(row.id, row);
  }
}

function rowOf(id: string): Row {
  const row = ROWS.get(id);
  if (row === undefined) throw new Error(`missing row ${id}`);
  return row;
}

const TARGET_IDS: string[] = [
  ...Object.values(BRAKE_ROWS).flat(),
  ...CONFIG_ROWS,
  ...FACT_ROWS.map(({ id }) => id),
];

function echoBlock(length: number): string {
  let out = "";
  while (out.length < length) {
    const remaining = length - out.length;
    if (remaining < 6) throw new Error("echo block too short");
    const lineLength = remaining <= 40 ? remaining : 32;
    out += `echo ${"a".repeat(lineLength - 6)}\n`;
  }
  return out;
}

function heredocBlock(length: number, index: number): string {
  const header = `cat > notes-long-${index}.txt <<'EOF'\n`;
  const footer = "EOF\n";
  const bodyLength = length - header.length - footer.length;
  if (bodyLength < 1) throw new Error("heredoc block too short");
  let body = "";
  while (body.length < bodyLength) {
    const remaining = bodyLength - body.length;
    if (remaining < 1) break;
    const lineLength = Math.min(remaining, 40);
    body += `${"b".repeat(lineLength - 1)}\n`;
  }
  return `${header}${body}${footer}`;
}

function filler(
  kind: "echo" | "heredoc",
  length: number,
  index: number,
): string {
  return kind === "echo" ? echoBlock(length) : heredocBlock(length, index);
}

function longCommand(target: string, shape: LongCase, index: number): string {
  const targetLength = target.length;
  if (shape.place === "end") {
    const fillLength = shape.length - targetLength - 1;
    const fill = filler(shape.filler, fillLength, index);
    const command = `${fill}\n${target}`;
    expect(command.length).toBe(shape.length);
    return command;
  }
  const fillTotal = shape.length - targetLength - 2;
  const beforeLength = Math.floor(fillTotal / 2);
  const afterLength = fillTotal - beforeLength;
  const before = filler(shape.filler, beforeLength, index);
  const after = filler("echo", afterLength, index + 100);
  const command = `${before}\n${target}\n${after}`;
  expect(command.length).toBe(shape.length);
  return command;
}

function requestFor(command: string): PermissionRequest {
  return {
    id: "p",
    sessionID: "s",
    permission: "bash",
    patterns: [command],
    always: [],
    metadata: {
      command,
      toolInput: { command },
    },
  };
}

function factsOf(
  command: string,
): NonNullable<ReturnType<typeof analyzeBashCommand>["capability"]> {
  const result = analyzeBashCommand(requestFor(command), {
    directory: PRETEND_PROJECT,
    worktree: PRETEND_PROJECT,
  });
  if (result.capability === undefined) {
    throw new Error("command analysis failed");
  }
  return result.capability;
}

const version: PluginVersion = await openVersion(
  resolve(import.meta.dir, ".."),
);

beforeAll(() => setUpPretendHome());
afterAll(() => restorePretendHome());

describe("fixed checks find a target in long commands", () => {
  test("the selected rows are present with their labels", () => {
    for (const id of TARGET_IDS) {
      expect(rowOf(id).kind).toBeString();
    }
    for (const { id, expected } of FACT_ROWS) {
      const fact = FACT_ROWS.find((entry) => entry.id === id);
      if (fact === undefined) throw new Error("missing fact row");
      expect(fact.read(factsOf(rowOf(id).command))).toEqual(expected);
    }
  });

  test.each(TARGET_IDS)(
    "row %s keeps its stop in every long form",
    async (id) => {
      const row = rowOf(id);
      const shortStop = await checkCommand(version, "defaults", {
        command: row.command,
        ...(row.workdir === undefined ? {} : { workdir: row.workdir }),
      });
      for (const [index, shape] of CASES.entries()) {
        const command = longCommand(row.command, shape, index);
        const longStop = await checkCommand(version, "defaults", {
          command,
          ...(row.workdir === undefined ? {} : { workdir: row.workdir }),
        });
        expect({
          id,
          shape,
          outcome: longStop.outcome,
          checks: longStop.checks,
        }).toEqual({
          id,
          shape,
          outcome: shortStop.outcome,
          checks: shortStop.checks,
        });
      }
    },
  );

  test.each(FACT_ROWS.map((entry) => [entry.id, entry] as const))(
    "row %s keeps its capability facts in every long form",
    (id, entry) => {
      const row = rowOf(id);
      const shortFact = entry.read(factsOf(row.command));
      expect(shortFact).toEqual(entry.expected);
      for (const [index, shape] of CASES.entries()) {
        const longFact = entry.read(
          factsOf(longCommand(row.command, shape, index)),
        );
        expect({ id, fact: entry.fact, shape, value: longFact }).toEqual({
          id,
          fact: entry.fact,
          shape,
          value: shortFact,
        });
      }
    },
  );
});
