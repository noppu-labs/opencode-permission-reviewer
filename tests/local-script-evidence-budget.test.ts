import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundedEvidenceJson } from "../src/modules/evidence/files/bounded-evidence-json.ts";
import { enrichLocalScriptEvidence } from "../src/modules/evidence/local-script/local-script-evidence.ts";
import { localScriptText } from "../src/modules/evidence/local-script/local-script-record.ts";
import { QUOTED_SECRET } from "./evidence-redaction-fixtures.ts";
import { request } from "./helpers.ts";

const PREFIX = "LOCAL_SCRIPT_ANALYSIS\n";
const SHORTENED = "shortened to fit the evidence limit";
// Built by concatenation so secret scanners do not flag this file.
const GOOGLE_KEY = "AIza" + "SyB1c2D3e4F5g6H7i8J9k0L1m2N3o4P5q6r";
const TOKEN_VALUE = "abcdefghij" + "1234567890";
const APP_SOURCE = 'console.log("APPMARK");\n';

let dir = "";

function filler(length: number): string {
  return "x".repeat(length);
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "approval-reviewer-local-budget-"));
  const files: Array<[string, string]> = [
    ["big.sh", `# HEADMARK\n${filler(20_000)}\n`],
    ["small.sh", "echo SMALLMARK\n"],
    ["big-preload.js", `// PRELOADMARK\n${filler(20_000)}\n`],
    ["app.js", APP_SOURCE],
    ["multi.sh", `${'é"\\😀'.repeat(6000)}\n`],
    [
      "secret.sh",
      `${filler(2500)}\ntoken = "${QUOTED_SECRET}"\n${filler(5000)}\n`,
    ],
  ];
  for (let index = 1; index <= 5; index++) {
    files.push([`s${index}.sh`, `# MARK${index}\n${filler(3000)}\n`]);
  }
  for (let index = 1; index <= 60; index++) {
    files.push([`f${index}.sh`, `echo F${index}\n`]);
  }
  await Promise.all(
    files.map(([name, content]) => writeFile(join(dir, name), content)),
  );
});

afterAll(async () => {
  await rm(dir, { recursive: true });
});

async function evidence(command: string, maxChars: number): Promise<string> {
  return (
    await enrichLocalScriptEvidence(
      request({ patterns: [command], metadata: { command } }),
      dir,
      dir,
      maxChars,
    )
  ).text;
}

function json(text: string): string {
  expect(text.startsWith(PREFIX)).toBe(true);
  return text.slice(PREFIX.length);
}

type Parsed = Array<Record<string, unknown>>;

describe("local script evidence budget", () => {
  test("a long script keeps its head and later scripts stay", async () => {
    const text = await evidence("bash big.sh && bash small.sh", 8000);
    const body = json(text);
    expect(body.length).toBeLessThanOrEqual(8000);
    expect(text).toContain("HEADMARK");
    expect(text).toContain("SMALLMARK");
    expect(text).toContain("<omitted characters=");
    const records = JSON.parse(body) as Parsed;
    expect(records.map((record) => record.status)).toEqual([
      "truncated",
      "included",
    ]);
    expect(records[0]?.reason).toBe(SHORTENED);
    expect(records[0]).not.toHaveProperty("includedBytes");
    expect(records[0]).not.toHaveProperty("includedSha256");
    expect(records[1]).toHaveProperty("includedSha256");
  });

  test("every script keeps a record when several share a small budget", async () => {
    const command =
      "bash s1.sh && bash s2.sh && bash s3.sh && bash s4.sh && bash s5.sh";
    const body = json(await evidence(command, 6000));
    expect(body.length).toBeLessThanOrEqual(6000);
    const records = JSON.parse(body) as Parsed;
    expect(records).toHaveLength(5);
    for (const [index, record] of records.entries()) {
      expect(record.content).toContain(`MARK${index + 1}`);
    }
  });

  test("escaped and astral content still fits the budget and parses", async () => {
    // Quotes and backslashes grow when serialized; an astral character is
    // two UTF-16 units, so a cut between them would leave a lone surrogate.
    const body = json(await evidence("bash multi.sh", 3000));
    expect(body.length).toBeLessThanOrEqual(3000);
    const [record] = JSON.parse(body) as Parsed;
    expect(record?.status).toBe("truncated");
    const content = String(record?.content);
    expect(content).toContain("<omitted characters=");
    expect(content).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  test("a script that fits the budget is untouched", async () => {
    const records = JSON.parse(
      json(await evidence("bash small.sh", 8000)),
    ) as Parsed;
    expect(records[0]?.status).toBe("included");
    expect(String(records[0]?.content)).not.toContain("<omitted");
  });

  test("a quoted credential in a shortened script is redacted", async () => {
    const text = await evidence("bash secret.sh && bash small.sh", 3500);
    expect(text).toContain("SMALLMARK");
    expect(text).not.toContain(QUOTED_SECRET.slice(0, 6));
  });

  test("a large preload ahead of a small script leaves the script whole", async () => {
    const body = json(await evidence("node -r ./big-preload.js app.js", 4000));
    expect(body.length).toBeLessThanOrEqual(4000);
    const [preload, app] = JSON.parse(body) as Parsed;
    expect(String(preload?.path)).toEndWith("/big-preload.js");
    expect(preload?.status).toBe("truncated");
    expect(preload?.content).toContain("PRELOADMARK");
    expect(preload?.content).toContain("<omitted characters=");
    expect(String(app?.path)).toEndWith("/app.js");
    expect(app?.status).toBe("included");
    expect(app?.content).toBe(APP_SOURCE);
  });

  test("many scripts with metadata alone over the budget keep the first and the last", async () => {
    const command = Array.from(
      { length: 60 },
      (_, index) => `bash f${index + 1}.sh`,
    ).join(" && ");
    const body = json(await evidence(command, 3000));
    expect(body.length).toBeLessThanOrEqual(3000);
    const records = JSON.parse(body) as Parsed;
    expect(String(records[0]?.path)).toEndWith("/f1.sh");
    expect(String(records.at(-1)?.path)).toEndWith("/f60.sh");
    const marker = records.find((record) => record.kind === "omitted_records");
    expect(marker?.count).toBe(60 - (records.length - 1));
  });
});

describe("bounded evidence json", () => {
  function record(path: string, content: string): Record<string, unknown> {
    return {
      kind: "local_script",
      interpreter: "node",
      path,
      status: "included",
      size: content.length,
      includedBytes: content.length,
      includedSha256: "0".repeat(64),
      content,
    };
  }

  test("a large record first leaves the small last record whole", () => {
    const text = localScriptText(
      [record("pre.js", filler(20_000)), record("app.js", "SMALL")],
      4000,
    );
    const body = json(text);
    expect(body.length).toBeLessThanOrEqual(4000);
    const [pre, app] = JSON.parse(body) as Parsed;
    expect(pre?.status).toBe("truncated");
    expect(app?.content).toBe("SMALL");
    expect(app?.status).toBe("included");
  });

  test("metadata alone over the budget keeps the last record", () => {
    const records = Array.from({ length: 8 }, (_, index) =>
      record(`/some/long/path/to/script-${index}.js`, filler(500)),
    );
    const body = json(localScriptText(records, 1500));
    expect(body.length).toBeLessThanOrEqual(1500);
    const parsed = JSON.parse(body) as Parsed;
    expect(parsed[0]?.path).toBe("/some/long/path/to/script-0.js");
    expect(parsed.at(-1)?.path).toBe("/some/long/path/to/script-7.js");
    expect(parsed.some((item) => item.kind === "omitted_records")).toBe(true);
  });

  test("an empty content with metadata over the budget still ends", () => {
    const records = [
      record("/w/a.sh", ""),
      ...Array.from({ length: 6 }, (_, index) =>
        record(`/w/b${index}.sh`, filler(500)),
      ),
      record("/w/c.sh", ""),
    ];
    const parsed = JSON.parse(
      boundedEvidenceJson(records, 1000, "t"),
    ) as Parsed;
    expect(parsed[0]?.path).toBe("/w/a.sh");
    expect(parsed.at(-1)?.path).toBe("/w/c.sh");
  });

  test("records over the budget all stay and fit, across counts and budgets", () => {
    for (let count = 2; count <= 8; count++) {
      const records = Array.from({ length: count }, (_, index) =>
        record(`/w/s${index}.sh`, `# S${index}\n${filler(1000 * (index + 1))}`),
      );
      const metadataOnly = boundedEvidenceJson(
        records.map((item) => ({ ...item, content: "" })),
        Number.MAX_SAFE_INTEGER,
        "test",
      ).length;
      for (const budget of [2000, 3000, 5000, 8000, 13_000, 21_000]) {
        const text = boundedEvidenceJson(records, budget, "test");
        if (metadataOnly + count * 40 > budget) continue;
        expect(text.length).toBeLessThanOrEqual(budget);
        const parsed = JSON.parse(text) as Parsed;
        expect(parsed).toHaveLength(count);
        for (const [index, item] of parsed.entries()) {
          expect(item.path).toBe(`/w/s${index}.sh`);
        }
      }
    }
  });

  test("a cut through a credential never shows part of it", () => {
    const content = `${filler(300)}\nconst KEY = ${GOOGLE_KEY};\ntoken = "${TOKEN_VALUE}"\n${filler(3000)}`;
    const records = [record("/w/key.js", content)];
    const base = boundedEvidenceJson(
      [{ ...records[0], content: "" }],
      Number.MAX_SAFE_INTEGER,
      "test",
    ).length;
    for (let budget = base + 150; budget < base + 600; budget++) {
      const text = boundedEvidenceJson(records, budget, "test");
      expect(text.length).toBeLessThanOrEqual(budget);
      expect(text).not.toContain(GOOGLE_KEY.slice(0, 6));
      expect(text).not.toContain(TOKEN_VALUE.slice(0, 6));
    }
  });

  test("a credential wrapped onto the next line stays hidden when shortened", () => {
    const wrapped = `export API_TOKEN=${"Abcdefgh" + "12345678Xyzw"}\n\t${"Qwertyuiop" + "123456ZXCVbn"}\n`;
    const records = [record("/w/wrap.sh", `${wrapped}${filler(5000)}`)];
    const text = boundedEvidenceJson(records, 1200, "test");
    expect(text).toContain("<omitted characters=");
    expect(text).not.toContain("Qwerty");
    expect(text).not.toContain("Abcdef");
  });

  test("the omitted count is measured on the redacted text", () => {
    const content = `token = "${TOKEN_VALUE}"\n${filler(2000)}`;
    const text = boundedEvidenceJson([record("/w/c.sh", content)], 900, "t");
    const [item] = JSON.parse(text) as Parsed;
    const shown = String(item?.content);
    const count = Number(/<omitted characters="(\d+)" \/>/.exec(shown)?.[1]);
    const redactedLength = `token = "[REDACTED:credential]"\n${filler(2000)}`
      .length;
    const head = shown.slice(0, shown.lastIndexOf("\n<omitted"));
    expect(head.length + count).toBe(redactedLength);
  });

  test("records within the budget are serialized unchanged", () => {
    const records = [record("/w/a.sh", "echo A")];
    expect(boundedEvidenceJson(records, 10_000, "test")).toBe(
      JSON.stringify(records, null, 2),
    );
  });
});
