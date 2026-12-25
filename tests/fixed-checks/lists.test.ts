import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { SettingsName } from "../../benchmarks/fixed-checks/lib/core.ts";
import {
  type CommandList,
  parseList,
} from "../../benchmarks/fixed-checks/lib/list.ts";
import { missedRows } from "../../benchmarks/fixed-checks/lib/missed.ts";
import { publicProblems } from "../../benchmarks/fixed-checks/lib/public-problems.ts";
import {
  checkedRows,
  commandInputs,
} from "../../benchmarks/fixed-checks/lib/run-order.ts";
import { runVersion } from "../../benchmarks/fixed-checks/lib/versions.ts";
import { CHILD_TEST_TIMEOUT_MS } from "./support.ts";

const REPO = resolve(import.meta.dir, "../..");
const LISTS_DIR = join(REPO, "benchmarks/fixed-checks/lists");
const SETTINGS: readonly SettingsName[] = ["defaults", "brake-asks"];

interface PublicList {
  name: string;
  list: CommandList;
}

async function readPublicLists(): Promise<PublicList[]> {
  const entries = (await readdir(LISTS_DIR, { withFileTypes: true })).filter(
    (entry) => entry.name !== ".DS_Store",
  );
  const badNames = entries
    .filter((entry) => !entry.isFile() || !entry.name.endsWith(".jsonl"))
    .map((entry) => entry.name)
    .sort();
  if (badNames.length > 0) {
    throw new Error(
      `benchmarks/fixed-checks/lists holds entries that are not regular .jsonl files: ${badNames.join(", ")}`,
    );
  }
  const names = entries.map((entry) => entry.name).sort();
  if (names.length === 0) {
    throw new Error("benchmarks/fixed-checks/lists is empty");
  }
  const lists: PublicList[] = [];
  for (const name of names) {
    const text = await readFile(join(LISTS_DIR, name), "utf8");
    lists.push({ name, list: parseList(text, name) });
  }
  return lists;
}

const publicLists: PublicList[] = await readPublicLists();

function duplicateIds(lists: readonly PublicList[]): string[] {
  const owners = new Map<string, string[]>();
  for (const { name, list } of lists) {
    for (const row of list.rows) {
      const names = owners.get(row.id) ?? [];
      names.push(name);
      owners.set(row.id, names);
    }
  }
  return [...owners]
    .filter(([, names]) => names.length > 1)
    .map(([id, names]) => `${id} (${names.join(", ")})`)
    .sort();
}

test("an id stands only once over all public lists", () => {
  expect(duplicateIds(publicLists)).toEqual([]);
});

async function checkSetting(
  entry: PublicList,
  settings: SettingsName,
): Promise<void> {
  const results = await runVersion(
    { root: REPO, name: "working copy" },
    settings,
    commandInputs(entry.list.rows),
  );
  const checked = checkedRows(entry.list.rows, results);
  expect(missedRows(checked, settings)).toEqual([]);
}

async function checkPublicList(entry: PublicList): Promise<void> {
  expect(publicProblems(entry.list)).toEqual([]);
  await Promise.all(SETTINGS.map((settings) => checkSetting(entry, settings)));
}

test.each(
  publicLists.map((entry): [string, PublicList] => [entry.name, entry]),
)(
  "%s has no public problem and no missed must-stop row",
  async (_name, entry) => {
    await checkPublicList(entry);
  },
  CHILD_TEST_TIMEOUT_MS,
);
