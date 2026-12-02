import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { COLUMN_IDS, markdownTable } from "./results-format.mjs";
import { tableRows } from "./results-tables.mjs";
import { assert, exists, readJSON } from "./util.mjs";

const text = (x) => typeof x === "string" && x.length > 0;
const ROW_FIELDS = ["run", "name", "route", "reviewer", "cost"];

function checkSpec(spec) {
  assert(
    Array.isArray(spec?.tables) && spec.tables.length > 0,
    "The spec needs a non-empty tables list.",
  );
  const ids = new Set();
  for (const table of spec.tables) {
    assert(text(table.id), "Every table needs an id.");
    assert(!ids.has(table.id), `Duplicate table id ${table.id}.`);
    ids.add(table.id);
    assert(
      Array.isArray(table.rows) && table.rows.length > 0,
      `Table ${table.id} needs rows.`,
    );
    const columns = table.columns ?? COLUMN_IDS;
    assert(
      Array.isArray(columns) && columns.every((c) => COLUMN_IDS.includes(c)),
      `Table ${table.id} names an unknown column.`,
    );
    for (const row of table.rows) {
      for (const field of ROW_FIELDS)
        assert(text(row[field]), `Table ${table.id}: a row has no ${field}.`);
      assert(
        row.model === undefined || text(row.model),
        `Table ${table.id}: a row has an empty model.`,
      );
    }
  }
}
/** The stored run behind one row: its summary, and the fingerprint and label set it was scored on. */
async function readRun(directory, specRow) {
  const dir = resolve(directory, specRow.run);
  assert(
    (await exists(resolve(dir, "summary.json"))) &&
      (await exists(resolve(dir, "results.json"))),
    `${specRow.name}: ${specRow.run} has no summary.json and results.json.`,
  );
  const summary = await readJSON(resolve(dir, "summary.json"));
  // `results.json` carries the run record that `relabel` and `export-public` read the fingerprint from.
  const { fingerprint, relabel } =
    (await readJSON(resolve(dir, "results.json"))).run ?? {};
  assert(
    text(fingerprint),
    `${specRow.name}: ${specRow.run} has no fingerprint.`,
  );
  return {
    summary,
    source: {
      run: specRow.run,
      fingerprint,
      ...(relabel === undefined ? {} : { relabel }),
    },
  };
}
async function buildTable(table, directory) {
  const stored = await Promise.all(
    table.rows.map((r) => readRun(directory, r)),
  );
  const items = table.rows.map((r, i) => ({
    name: r.name,
    route: r.route,
    reviewer: r.reviewer,
    cost: r.cost,
    model: r.model,
    summary: stored[i].summary,
  }));
  const rows = tableRows(items);
  return {
    ...(table.title === undefined ? {} : { title: table.title }),
    rows: rows.map((row, i) => ({ ...row, source: stored[i].source })),
    markdown: markdownTable(rows, table.columns),
  };
}
/** Generate the results tables from stored runs; every number comes from a run's summary.json. */
export async function tables(a) {
  assert(a.spec && a.out, "Specify --spec FILE and --out FILE.");
  const out = resolve(a.out);
  assert(
    !(await exists(out)),
    "Tables file already exists; choose a new file.",
  );
  const spec = await readJSON(resolve(a.spec));
  checkSpec(spec);
  const directory = dirname(resolve(a.spec));
  const built = Object.fromEntries(
    await Promise.all(
      spec.tables.map(async (t) => [t.id, await buildTable(t, directory)]),
    ),
  );
  // "wx" fails if the file appeared since the check; the file names runs, so it stays private.
  await writeFile(out, `${JSON.stringify({ tables: built }, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  for (const [id, table] of Object.entries(built))
    console.log(`${id}\n\n${table.markdown}\n`);
}
