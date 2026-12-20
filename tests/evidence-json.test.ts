import { describe, expect, test } from "bun:test";
import { evidenceJson } from "../src/utils/evidence-json.ts";
import { redactSecrets } from "../src/utils/redact.ts";
import { KEY_BEGIN, KEY_BODY, KEY_END } from "./evidence-redaction-fixtures.ts";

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

describe("private keys split across several strings", () => {
  const hidden = (out: string): void => {
    expect(out).not.toContain(KEY_BODY);
    expect(out).toContain("[REDACTED:pem]");
    expect(redactSecrets(out)).toBe(out);
    expect(evidenceJson(JSON.parse(out))).toBe(out);
  };

  test("header, body and end marker in separate array elements", () => {
    hidden(evidenceJson({ lines: [KEY_BEGIN, KEY_BODY, KEY_END] }));
  });

  test("header, body and end marker in separate fields", () => {
    hidden(evidenceJson({ header: KEY_BEGIN, body: KEY_BODY, end: KEY_END }));
  });

  test("a complete block in one string is redacted", () => {
    hidden(evidenceJson({ k: `${KEY_BEGIN}\n${KEY_BODY}\n${KEY_END}` }));
  });

  test("a credential in a quoted string after a header in the same string is still absent", () => {
    const out = evidenceJson({ s: `echo ${KEY_BEGIN}; ${ASSIGNMENT}` });
    expect(out).not.toContain(VALUE);
    expect(redactSecrets(out)).toBe(out);
  });

  test("a complete block plus a quoted credential in one string", () => {
    const out = evidenceJson({
      s: `${KEY_BEGIN}\n${KEY_BODY}\n${KEY_END} && echo ${ASSIGNMENT}`,
    });
    expect(out).not.toContain(KEY_BODY);
    expect(out).not.toContain(VALUE);
    expect(out).toContain("[REDACTED:pem]");
    expect(redactSecrets(out)).toBe(out);
  });

  test("a quoted credential alone is idempotent", () => {
    const out = evidenceJson({ s: ASSIGNMENT });
    expect(redactSecrets(out)).toBe(out);
    expect(evidenceJson(JSON.parse(out))).toBe(out);
  });

  test("a service-account shape split across two strings", () => {
    hidden(
      evidenceJson({
        a: `"private_key": "${KEY_BEGIN}\\n${KEY_BODY}`,
        b: `${KEY_BODY}\\n${KEY_END}\\n`,
      }),
    );
  });

  test("a service-account shape split across three array elements", () => {
    hidden(
      evidenceJson([
        `"private_key": "${KEY_BEGIN}\\n${KEY_BODY}`,
        KEY_BODY,
        `${KEY_BODY}\\n${KEY_END}\\n`,
      ]),
    );
  });

  test("an exported PRIVATE_KEY with the end marker in a later string", () => {
    hidden(
      evidenceJson({
        a: `export PRIVATE_KEY='${KEY_BEGIN}\\n${KEY_BODY}`,
        b: `${KEY_BODY}\\n${KEY_END}'`,
      }),
    );
  });

  test("token=<header><body> with the end marker in a later string", () => {
    hidden(
      evidenceJson({
        a: `token=${KEY_BEGIN}${KEY_BODY}`,
        b: `${KEY_BODY}${KEY_END}`,
      }),
    );
  });

  test("control characters in a string with a marker are left intact", () => {
    const text = `a\u00010\u0001b ${KEY_BEGIN}`;
    const out = evidenceJson({ s: text });
    expect(out).toContain("\\u00010\\u0001b");
  });
});

describe("a credential value wrapped onto later lines", () => {
  // Built by concatenation so secret scanners do not flag the fixture.
  const FIRST = "FILLER" + "FILLER";
  const NEXT = "zq9Xv7Lm3K" + "p0Rt5W";
  const LAST = "QUJDREVGR0hJSktM" + "TU5PUFFSU1RVVldYWVo=";

  for (const [name, separator] of [
    ["a newline", "\n"],
    ["CRLF", "\r\n"],
    ["a tab", "\t"],
    ["a blank line", "\n\n"],
  ] as const) {
    test(`the continuation after ${name} is redacted with the value`, () => {
      const out = evidenceJson({ s: `API_TOKEN=${FIRST}${separator}${NEXT}` });
      expect(out).not.toContain(FIRST);
      expect(out).not.toContain(NEXT);
      expect(out).toContain("[REDACTED:credential]");
    });
  }

  test("every wrapped line is redacted", () => {
    const out = evidenceJson({
      s: `SSH_PRIVATE_KEY=${FIRST}\n${NEXT}\n${LAST}\nls -la`,
    });
    expect(out).not.toContain(NEXT);
    expect(out).not.toContain(LAST);
    expect(out).toContain("ls -la");
  });

  for (const after of ["echo done", "/usr/local/bin/run-nightly-job", "ok"]) {
    test(`ordinary text after the line break stays visible: ${after}`, () => {
      const out = evidenceJson({ s: `password=${FIRST}\n${after}` });
      expect(out).not.toContain(FIRST);
      expect(out).toContain(after);
    });
  }

  test("a marker already in the input is not extended", () => {
    const input = `API_TOKEN=[REDACTED:credential]\n${NEXT}`;
    expect(evidenceJson({ s: input })).toContain(NEXT);
  });

  test("long inputs after a value finish in linear time", () => {
    const start = performance.now();
    evidenceJson({ s: `API_TOKEN=${FIRST}${"\n".repeat(50_000)}x` });
    evidenceJson({ s: `API_TOKEN=${FIRST}\n${"aB3".repeat(30_000)};` });
    evidenceJson({ s: `API_TOKEN=${FIRST}\n${"a".repeat(40)}`.repeat(2_000) });
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  test("redacting twice changes nothing", () => {
    const once = evidenceJson({ s: `API_TOKEN=${FIRST}\n${NEXT}\necho done` });
    expect(redactSecrets(once)).toBe(once);
    expect(evidenceJson(JSON.parse(once))).toBe(once);
  });
});
