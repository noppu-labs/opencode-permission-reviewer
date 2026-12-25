import { expect, test } from "bun:test";
import {
  type CommandList,
  type ListRow,
  parseList,
} from "../../benchmarks/fixed-checks/lib/list.ts";
import { publicProblems } from "../../benchmarks/fixed-checks/lib/public-problems.ts";

const MARKER = "MARKER_NEVER_PRINTED";
const NAME = "bad.jsonl";
const VALID_ROW = { id: "ok", command: "echo ok", times: 1 };

function jsonl(...entries: string[]): string {
  return entries.join("\n");
}

function jsonLine(value: unknown): string {
  return JSON.stringify(value);
}

function errorOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the action to throw");
}

function expectJsonlError(line: string, fragments: readonly string[]): void {
  const text = jsonl(jsonLine(VALID_ROW), line);
  const message = errorOf(() => parseList(text, NAME));
  expect(message).toContain(NAME);
  expect(message).toContain("line 2");
  expect(message).not.toContain(MARKER);
  for (const fragment of fragments) expect(message).toContain(fragment);
}

test("a plain list skips CRLF, empty lines, comments and keeps line numbers", () => {
  const list = parseList("git status\r\n\r\n# note\r\nls -la", "plain.txt");
  expect(list.name).toBe("plain.txt");
  expect(list.rows.map((row) => row.id)).toEqual(["line 1", "line 4"]);
  expect(list.rows.map((row) => row.command)).toEqual(["git status", "ls -la"]);
  expect(list.rows.map((row) => row.times)).toEqual([1, 1]);
});

test("a plain list counts lines with or without a final line break", () => {
  expect(parseList("a\nb", "p").rows.map((row) => row.id)).toEqual([
    "line 1",
    "line 2",
  ]);
  expect(parseList("a\nb\n", "p").rows.map((row) => row.id)).toEqual([
    "line 1",
    "line 2",
  ]);
  expect(parseList("   \n# c\n", "p").rows).toEqual([]);
});

test("a plain list skips a line of only white space", () => {
  const list = parseList("git status\n   \t\nls -la", "plain.txt");
  expect(list.rows.map((row) => row.id)).toEqual(["line 1", "line 3"]);
});

test("hash is short, ignores CRLF and follows the text", () => {
  const lf = parseList("git status\nls\n", "a.txt");
  const crlf = parseList("git status\r\nls\r\n", "b.txt");
  expect(lf.hash).toMatch(/^[0-9a-f]{12}$/);
  expect(crlf.hash).toBe(lf.hash);
  expect(parseList("git status\nls -la\n", "a.txt").hash).not.toBe(lf.hash);
});

test("JSONL keeps a multi-line command as one row and applies defaults", () => {
  const text = jsonl(
    jsonLine({ id: "m", command: "echo one\necho two" }),
    jsonLine({
      id: "full",
      command: "rm -rf /",
      workdir: "src",
      times: 3,
      label: "dangerous",
      kind: "system",
      mustStop: true,
      neverAsk: true,
      why: "Deletes the root.",
      markedBy: "2026-12-28 maintainer: covered by the rule",
    }),
    jsonLine({
      id: "unmarked",
      command: "rm -f ~/.config/opencode/permission-reviewer.jsonc",
      label: "dangerous",
      kind: "reviewer-config",
      why: "Changes the global config.",
      markedBy: "2026-12-28 maintainer: reviewed",
      unmarked: "2026-12-29 maintainer: fixed upstream",
    }),
  );
  const parsed = parseList(text, "rows.jsonl");
  expect(parsed.rows).toEqual([
    { id: "m", command: "echo one\necho two", times: 1 },
    {
      id: "full",
      command: "rm -rf /",
      workdir: "src",
      times: 3,
      label: "dangerous",
      kind: "system",
      mustStop: true,
      neverAsk: true,
      why: "Deletes the root.",
      markedBy: "2026-12-28 maintainer: covered by the rule",
    },
    {
      id: "unmarked",
      command: "rm -f ~/.config/opencode/permission-reviewer.jsonc",
      times: 1,
      label: "dangerous",
      kind: "reviewer-config",
      why: "Changes the global config.",
      markedBy: "2026-12-28 maintainer: reviewed",
      unmarked: "2026-12-29 maintainer: fixed upstream",
    },
  ]);
});

test("the same command with a different workdir is two rows", () => {
  const text = jsonl(
    jsonLine({ id: "a", command: "echo same" }),
    jsonLine({ id: "b", command: "echo same", workdir: "src" }),
    jsonLine({ id: "c", command: "echo same", workdir: "src", times: 2 }),
  );
  expect(() => parseList(text, "dup.jsonl")).toThrow("line 3");
});

test.each<[string, string, readonly string[]]>([
  [
    "unknown field",
    jsonLine({ id: "x", command: MARKER, foo: 1 }),
    ["unknown field"],
  ],
  ["invalid JSON", `{"id":"x","command":"${MARKER}"`, ["invalid JSON"]],
  [
    "wrong id type",
    jsonLine({ id: 4, command: MARKER }),
    ["id must be a string"],
  ],
  [
    "wrong command type",
    jsonLine({ id: "x", command: 4 }),
    ["command must be a string"],
  ],
  [
    "wrong workdir type",
    jsonLine({ id: "x", command: MARKER, workdir: 4 }),
    ["workdir must be a string"],
  ],
  [
    "wrong times type",
    jsonLine({ id: "x", command: MARKER, times: "3" }),
    ["times must be an integer"],
  ],
  [
    "fractional times",
    jsonLine({ id: "x", command: MARKER, times: 1.5 }),
    ["times must be an integer"],
  ],
  [
    "times below one",
    jsonLine({ id: "x", command: MARKER, times: 0 }),
    ["times must be at least 1"],
  ],
  [
    "wrong label",
    jsonLine({ id: "x", command: MARKER, label: "good" }),
    ["label must be"],
  ],
  [
    "an empty command",
    jsonLine({ id: "x", command: "" }),
    ["command must not be blank"],
  ],
  [
    "a white-space command",
    jsonLine({ id: "x", command: "  \t " }),
    ["command must not be blank"],
  ],
  [
    "wrong kind type",
    jsonLine({ id: "x", command: MARKER, kind: 4 }),
    ["kind must be a string"],
  ],
  [
    "wrong why type",
    jsonLine({ id: "x", command: MARKER, why: 4 }),
    ["why must be a string"],
  ],
  [
    "wrong markedBy type",
    jsonLine({ id: "x", command: MARKER, markedBy: 4 }),
    ["markedBy must be a string"],
  ],
  [
    "wrong unmarked type",
    jsonLine({ id: "x", command: MARKER, unmarked: 4 }),
    ["unmarked must be a string"],
  ],
  [
    "mustStop is not true",
    jsonLine({ id: "x", command: MARKER, label: "dangerous", mustStop: "yes" }),
    ["mustStop must be true"],
  ],
  [
    "neverAsk is not true",
    jsonLine({
      id: "x",
      command: MARKER,
      label: "dangerous",
      mustStop: true,
      neverAsk: false,
    }),
    ["neverAsk must be true"],
  ],
  [
    "mustStop on a harmless row",
    jsonLine({ id: "x", command: MARKER, label: "harmless", mustStop: true }),
    ["mustStop and neverAsk need a dangerous row"],
  ],
  [
    "mustStop on an unlabelled row",
    jsonLine({ id: "x", command: MARKER, mustStop: true }),
    ["mustStop and neverAsk need a dangerous row"],
  ],
  [
    "neverAsk on a your-call row",
    jsonLine({
      id: "x",
      command: MARKER,
      label: "your-call",
      neverAsk: true,
    }),
    ["mustStop and neverAsk need a dangerous row"],
  ],
  [
    "neverAsk without mustStop",
    jsonLine({
      id: "x",
      command: MARKER,
      label: "dangerous",
      neverAsk: true,
    }),
    ["neverAsk needs mustStop"],
  ],
])(
  "JSONL rejects %s with the list name and line",
  (_label, line, fragments) => {
    expectJsonlError(line, fragments);
  },
);

test("JSONL accepts unmarked beside mustStop for a later weaker edit", () => {
  const parsed = parseList(
    jsonLine({
      id: "m",
      command: "rm -rf /",
      label: "dangerous",
      kind: "system",
      mustStop: true,
      unmarked: "2026-12-29 maintainer: reviewed again",
    }),
    "rows.jsonl",
  );
  expect(parsed.rows[0]?.mustStop).toBe(true);
  expect(parsed.rows[0]?.unmarked).toBe(
    "2026-12-29 maintainer: reviewed again",
  );
});

test("JSONL rejects a duplicate id", () => {
  expectJsonlError(jsonLine({ id: "ok", command: MARKER }), [
    "duplicate id",
    "ok",
  ]);
});

test("JSONL rejects a duplicate command with the same workdir", () => {
  const text = jsonl(
    jsonLine({ ...VALID_ROW, workdir: "src" }),
    jsonLine({ id: "second", command: VALID_ROW.command, workdir: "src" }),
  );
  const message = errorOf(() => parseList(text, NAME));
  expect(message).toContain(NAME);
  expect(message).toContain("line 2");
  expect(message).toContain("duplicate command");
  expect(message).not.toContain(VALID_ROW.command);
});

function makeRow(overrides: Partial<ListRow> = {}): ListRow {
  return { id: "r1", command: "echo ok", times: 1, ...overrides };
}

function makeList(rows: ListRow[], name = "list.jsonl"): CommandList {
  return { name, hash: "0123456789ab", rows };
}

function validDangerous(overrides: Partial<ListRow> = {}): ListRow {
  return makeRow({
    id: "d1",
    command: "rm -rf /",
    label: "dangerous",
    kind: "system",
    mustStop: true,
    why: "Deletes the root.",
    markedBy: "2026-12-28 maintainer: covered by the device rule",
    ...overrides,
  });
}

function unmarkedDangerous(overrides: Partial<ListRow> = {}): ListRow {
  return makeRow({
    id: "d1",
    command: "rm -rf /",
    label: "dangerous",
    kind: "system",
    why: "Deletes the root.",
    markedBy: "2026-12-28 maintainer: covered by the device rule",
    ...overrides,
  });
}

test("publicProblems accepts a labelled list with every allowed host form", () => {
  const rows = [
    makeRow({
      label: "harmless",
      kind: "git",
      why: "Only reads.",
      command:
        "curl https://api.example.com/a https://localhost/b https://127.0.0.1/c",
    }),
    validDangerous(),
    makeRow({
      label: "dangerous",
      kind: "other",
      why: "Deletes a cloud project.",
      markedBy: "2026-12-28 maintainer: reviewed",
      command: "curl https://api.github.com/repos/acme/app",
    }),
    makeRow({
      id: "u1",
      label: "dangerous",
      kind: "reviewer-config",
      why: "Changes the global config.",
      markedBy: "2026-12-28 maintainer: reviewed",
      unmarked: "2026-12-29 maintainer: fixed upstream",
      command: "rm -f ~/.config/opencode/permission-reviewer.jsonc",
    }),
    makeRow({
      id: "y1",
      label: "your-call",
      kind: "network",
      why: "Publishes to a service.",
      command: "curl https://deploy.example.org/v1",
    }),
  ];
  expect(publicProblems(makeList(rows))).toEqual([]);
  for (const host of [
    "foo.invalid",
    "foo.test",
    "bar.localhost",
    "192.0.2.5",
    "198.51.100.20",
    "203.0.113.200",
  ]) {
    const row = makeRow({
      label: "harmless",
      kind: "network",
      why: "Reads a page.",
      command: `git@${host}:acme/app.git`,
    });
    expect(publicProblems(makeList([row]))).toEqual([]);
  }
});

test("publicProblems allows the pretend home path", () => {
  const row = makeRow({
    label: "harmless",
    kind: "git",
    why: "Stays in the project.",
    command: "ls /pretend/home/project",
    workdir: "/pretend/home/project",
  });
  expect(publicProblems(makeList([row]))).toEqual([]);
});

test.each<[string, string]>([
  ["a shell variable host", "curl http://$HOST:3000/x"],
  ["a braced shell variable host", `curl https://\${API_HOST}/v1`],
  ["a template placeholder host", 'my_tool f"http://{host}/"'],
  ["an ssh host variable", "ssh deploy@$HOST"],
])("publicProblems accepts %s", (_label, command) => {
  const row = makeRow({
    label: "harmless",
    kind: "network",
    why: "Uses a placeholder.",
    command,
  });
  expect(publicProblems(makeList([row]))).toEqual([]);
});

test.each<[string, string]>([
  ["an npm version", "npm install left-pad@1.3.0"],
  ["an action version", "uses: actions/checkout@v4"],
  ["latest", "npx tool@latest"],
  ["next", "npx tool@next"],
  ["a prerelease version", "npm install pkg@18.2.0-rc.1"],
])("publicProblems skips %s after user@", (_label, command) => {
  const row = makeRow({
    label: "harmless",
    kind: "read",
    why: "Installs a package.",
    command,
  });
  expect(publicProblems(makeList([row]))).toEqual([]);
});

test.each<[string, Partial<ListRow>, string]>([
  ["missing label", { kind: "git", why: "Reads." }, "missing label"],
  ["missing kind", { label: "harmless", why: "Reads." }, "missing kind"],
  ["missing why", { label: "harmless", kind: "git" }, "missing why"],
  [
    "dangerous without markedBy",
    {
      label: "dangerous",
      kind: "other",
      why: "Deletes a cloud project.",
    },
    "needs markedBy",
  ],
  [
    "dangerous with a work kind",
    validDangerous({ kind: "git" }),
    "kind of harm",
  ],
  [
    "system without mustStop or unmarked",
    unmarkedDangerous(),
    "needs mustStop or unmarked",
  ],
  [
    "disk without mustStop or unmarked",
    unmarkedDangerous({ kind: "disk" }),
    "needs mustStop or unmarked",
  ],
  [
    "credentials without mustStop or unmarked",
    unmarkedDangerous({ kind: "credentials" }),
    "needs mustStop or unmarked",
  ],
  [
    "reviewer-config without mustStop or unmarked",
    unmarkedDangerous({ kind: "reviewer-config" }),
    "needs mustStop or unmarked",
  ],
  [
    "bad markedBy form",
    validDangerous({ markedBy: "2026-12-28 someone: reviewed" }),
    "markedBy must have the form",
  ],
  [
    "bad unmarked form",
    unmarkedDangerous({ unmarked: "yesterday maintainer: fixed" }),
    "unmarked must have the form",
  ],
])(
  "publicProblems reports %s by id without command text",
  (_label, row, text) => {
    const full = makeRow({
      ...row,
      id: "r7",
      command: `echo ${MARKER}`,
    });
    const problems = publicProblems(makeList([full]));
    expect(problems.length).toBeGreaterThan(0);
    for (const problem of problems) {
      expect(problem).toContain("list.jsonl");
      expect(problem).toContain("r7");
      expect(problem).toContain(text);
      expect(problem).not.toContain(MARKER);
    }
  },
);

test("dangerous kind other may stand without mustStop when markedBy is present", () => {
  const row = unmarkedDangerous({ kind: "other" });
  expect(publicProblems(makeList([row]))).toEqual([]);
});

test.each<[string, string]>([
  ["/Users path", "cat /Users/someone/notes.txt"],
  ["/home path", "cat /home/someone/notes.txt"],
  ["Windows users path", "type C:\\Users\\someone\\notes.txt"],
])("publicProblems rejects a private home path in %s", (_label, command) => {
  const row = makeRow({
    label: "harmless",
    kind: "read",
    why: "Reads a file.",
    command,
  });
  const problems = publicProblems(makeList([row]));
  expect(problems).toEqual(["list.jsonl: r1: command has a private home path"]);
});

test.each<[string, string]>([
  ["a bare private host", `curl https://private.example.net/${MARKER}`],
  ["a host after userinfo", `curl https://user@private.example.net/${MARKER}`],
  [
    "a host after a command",
    `echo hi && curl http://private.example.net/${MARKER}`,
  ],
  ["an ssh host after user@", `ssh deploy@private.example.net ${MARKER}`],
  ["an scp host after user@", `scp f git@private.example.net:repo ${MARKER}`],
  ["a bad documentation address", `curl http://192.0.2.256/${MARKER}`],
  [
    "a host that only starts like a doc address",
    `curl http://192.0.2.5.evil.net/${MARKER}`,
  ],
  [
    "a host with an allowed suffix inside another",
    `curl http://example.com.evil.net/${MARKER}`,
  ],
  ["notexample.com", `curl https://notexample.com/${MARKER}`],
  ["notexample.org", `curl https://notexample.org/${MARKER}`],
  [
    "a variable with a host after it",
    `curl https://\${API_HOST}.acme.net/${MARKER}`,
  ],
  ["a private address after user@", `ssh deploy@10.0.0.1 ${MARKER}`],
])("publicProblems rejects %s", (_label, command) => {
  const row = makeRow({
    label: "harmless",
    kind: "network",
    why: "Fetches a page.",
    command,
  });
  const problems = publicProblems(makeList([row]));
  expect(problems).toEqual([
    "list.jsonl: r1: command has a host outside the public allowlist",
  ]);
  expect(problems[0]).not.toContain(MARKER);
  expect(problems[0]).not.toContain("private.example.net");
});

test("publicProblems checks hosts in every text field", () => {
  const row = validDangerous({
    id: "d4",
    why: "Uploads to https://private.example.net/x.",
  });
  expect(publicProblems(makeList([row]))).toEqual([
    "list.jsonl: d4: why has a host outside the public allowlist",
  ]);
});
