import { expect, test } from "bun:test";
import { evidenceJson } from "../src/utils/evidence-json.ts";
import { redactSecrets } from "../src/utils/redact.ts";

// Built by concatenation so secret scanners do not flag the fixture.
const VALUE = "abcdef1234" + "567890XYZ";
const ASSIGNMENT = `token = "${VALUE}"`;

test("redacts a quoted credential that plain serialization would have escaped", () => {
  const out = evidenceJson({ script: ASSIGNMENT });
  expect(out).not.toContain(VALUE);
  expect(out).toContain("[REDACTED:credential]");
});

test("redacts a credential inside an array of records and nested objects", () => {
  const out = evidenceJson([
    { a: { script: 'export DB_PASSWORD="s3cr3tvalue99"' } },
  ]);
  expect(out).not.toContain("s3cr3tvalue99");
});

test("non-string values serialize as JSON.stringify does", () => {
  const value = { n: 1, b: true, z: null, list: [1, "x"] };
  expect(evidenceJson(value)).toBe(JSON.stringify(value, null, 2));
});

test("map runs before redaction, so mapped strings are redacted too", () => {
  const out = evidenceJson({ big: 10n }, (item) =>
    typeof item === "bigint" ? ASSIGNMENT : item,
  );
  expect(out).toContain("[REDACTED:credential]");
});

test("redacting twice changes nothing", () => {
  const once = evidenceJson({ s: ASSIGNMENT });
  expect(redactSecrets(once)).toBe(once);
});

test("map is called for the root value before the string check", () => {
  const out = evidenceJson(5n, (item) =>
    typeof item === "bigint" ? "root" : item,
  );
  expect(out).toBe('"root"');
});
