import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  enrichSshEvidence,
  type SshEnrichmentResult,
} from "../src/modules/evidence/ssh/ssh-evidence.ts";
import { REDIRECTED_NOTE } from "../src/modules/evidence/ssh/ssh-redirected-entries.ts";
import { evidenceJson } from "../src/utils/evidence-json.ts";
import { PEM_TRUNCATED } from "../src/utils/redact.ts";
import { request } from "./helpers.ts";

const header = (kind: string, edge = "BEGIN"): string =>
  `-----${edge} ${kind}PRIVATE KEY${kind === "PGP " ? " BLOCK" : ""}-----`;
/** Kinds that a piped file may hold and still be included. A redirected file
 *  with one is blocked. */
const KINDS = ["PGP ", "DSA ", "ENCRYPTED "];
const KEY_PATH = ["AbCdEfGh", "1234567890", "QwErTyUiOp"].join("");
const PATHS: string[] = ["deploy.sh", KEY_PATH];
const SCRIPT = "echo redirected-text\n";
const HELD_BACK = {
  status: "blocked",
  reason:
    "the content is not shown because a private key or credential may be involved",
};

const FAR_SIDE =
  "the redirected file is on a heredoc line that may run elsewhere";

/** Text with the characters of a key body, the same in every run. */
const BASE64 = Array.from({ length: 40 }, (_, at) =>
  createHash("sha512").update(`body ${at}`).digest("base64").slice(0, 80),
).join("");
const wrapped = (text: string, width: number, rows: number): string[] =>
  Array.from({ length: rows }, (_, at) =>
    text.slice(at * width, (at + 1) * width),
  );
const LAST = `${BASE64.slice(3000, 3011)}=`;
const LINES: string[] = [...wrapped(BASE64, 64, 8), LAST];
const FIELDS = [
  "Proc-Type: 4,ENCRYPTED",
  "DEK-Info: AES-128-CBC,0123456789ABCDEF0123456789ABCDEF",
  "",
];
const BODIES: Record<string, string[]> = {
  "64 characters": LINES,
  "76 characters": [...wrapped(BASE64, 76, 7), LAST],
  "20 characters": [...wrapped(BASE64, 20, 20), LAST],
  "20 characters without digits": wrapped(BASE64.replace(/\d/g, ""), 20, 12),
  "12 characters": wrapped(BASE64, 12, 20),
  "one line": [BASE64.slice(0, 900)],
  CRLF: LINES.map((line) => `${line}\r`),
  "line numbers": LINES.map((line, at) => `${at + 1}  ${line}`),
  comments: LINES.map((line) => `# ${line}`),
  "PEM fields": [...FIELDS, ...LINES],
  "armor field": ["Version: GnuPG v2", "", ...LINES],
  "armor checksum": ["", ...LINES, "=aB3d"],
  "short last line": [BASE64.slice(0, 64), BASE64.slice(100, 109)],
};

interface Entry {
  kind: string;
  call?: number;
  redirections?: number;
  path?: string;
  status?: string;
  reason?: string;
  content?: string;
  stdin?: { content?: string };
  stdinSignals?: unknown;
  [field: string]: unknown;
}

let directory = "";
const write = (path: string, text: string): Promise<void> =>
  writeFile(join(directory, path), text);

beforeAll(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "ssh-layout-")));
  await mkdir(join(directory, "folder"));
  await write("z.sh", "echo from-z\n");
  await write("p.sh", "echo from-p\n");
  await Promise.all(PATHS.map((path) => write(path, SCRIPT)));
  await Promise.all(
    KINDS.map((kind) =>
      write(`${kind.trim()}.sh`, `grep -rn "${header(kind)}" src\n`),
    ),
  );
});

afterAll(async () => {
  await rm(directory, { recursive: true });
});

function enrich(
  command: string,
  maxChars = 60_000,
): Promise<SshEnrichmentResult> {
  return enrichSshEvidence(
    request({ patterns: [command], metadata: { command } }),
    directory,
    directory,
    maxChars,
  );
}

const entriesOf = (text: string): Entry[] =>
  JSON.parse(text.slice("SSH_ANALYSIS\n".length));

function split(text: string): {
  records: Entry[];
  notes: Entry[];
  redirected: Entry[];
} {
  const entries = entriesOf(text);
  const of = (kind: string): Entry[] =>
    entries.filter((entry) => entry.kind === kind);
  return {
    records: of("ssh"),
    notes: of("note"),
    redirected: of("ssh-redirected-stdin"),
  };
}

/** The records without the two fields that a redirection adds. */
const unmarked = (records: Entry[]): Entry[] =>
  records.map(({ call: _call, redirections: _count, ...record }) => record);

describe("where the redirected files are listed", () => {
  test("after the records and the note, each with its call", async () => {
    const { text } = await enrich(
      "cat p.sh | ssh h bash < z.sh; ssh h ls; ssh h bash < deploy.sh < <(gen) < z.sh",
    );
    const entries = entriesOf(text);
    expect(entries.map(({ kind }) => kind)).toEqual([
      "ssh",
      "ssh",
      "ssh",
      "note",
      ...Array.from({ length: 4 }, () => "ssh-redirected-stdin"),
    ]);
    const { records, redirected } = split(text);
    expect(
      records.map(({ call, redirections }) => [call, redirections]),
    ).toEqual([
      [1, 1],
      [undefined, undefined],
      [3, 3],
    ]);
    expect(records[0]?.stdin?.content).toBe("echo from-p\n");
    expect(records[2]).not.toHaveProperty("stdin");
    expect(redirected.map(({ call, path }) => [call, path])).toEqual([
      [1, join(directory, "z.sh")],
      [3, join(directory, "deploy.sh")],
      [3, undefined],
      [3, join(directory, "z.sh")],
    ]);
  });

  test("the signals of a file are in its own entry", async () => {
    await write("url.sh", "curl https://q.test\n");
    const { records, redirected } = split(
      (await enrich("cat p.sh | ssh h bash < url.sh")).text,
    );
    expect(JSON.stringify(records)).not.toContain("q.test");
    expect(redirected[0]?.stdinSignals).toMatchObject({
      outboundUrls: ["https://q.test"],
    });
  });

  test("text in the command is not counted as a redirection", async () => {
    const alone = split((await enrich("ssh h bash <<< ls")).text);
    expect(alone.records[0]).not.toHaveProperty("redirections");
    expect(alone.notes).toEqual([]);
    const beside = split((await enrich("ssh h bash <<< ls < z.sh")).text);
    expect(beside.records[0]?.redirections).toBe(1);
  });

  test("a source is listed where it is redirected last", async () => {
    const { redirected } = split(
      (await enrich("ssh h bash < z.sh < p.sh < z.sh")).text,
    );
    expect(redirected.map(({ path, times }) => [path, times])).toEqual([
      [join(directory, "p.sh"), undefined],
      [join(directory, "z.sh"), 2],
    ]);
  });

  test("the note says where text is the last redirection", async () => {
    const noteOf = async (command: string): Promise<unknown> =>
      split((await enrich(command)).text).notes[0]?.text;
    const last = "is text in the command, which is not listed.";
    expect(await noteOf("ssh h bash < p.sh <<< ls")).toBe(
      `${REDIRECTED_NOTE.text} The last redirection of call 1 ${last}`,
    );
    expect(
      await noteOf("ssh h < p.sh <<E; ssh h; ssh h < p.sh <<< ls\nls\nE"),
    ).toBe(`${REDIRECTED_NOTE.text} The last redirection of call 1, 3 ${last}`);
    expect(await noteOf("ssh h bash <<< ls < p.sh")).toBe(REDIRECTED_NOTE.text);
  });

  test.each([1, 700, 900, 1200, 1600, 2400, 5000])(
    "with %i characters more than the records nothing of them is lost",
    async (more) => {
      const piped = "cat p.sh | ssh h bash; cat z.sh | ssh h2 bash";
      const plain = await enrich(piped);
      const max = plain.text.length - "SSH_ANALYSIS\n".length + more;
      const { text } = await enrich(
        piped.replace("h bash;", "h bash < deploy.sh < z.sh;"),
        max,
      );
      const json = text.replace(/\n<ssh_redirections_not_shown .*$/, "");
      expect(json.length).toBeLessThanOrEqual(max + "SSH_ANALYSIS\n".length);
      expect(unmarked(split(json).records)).toEqual(split(plain.text).records);
    },
  );
});

describe("the note between the records and the redirected files", () => {
  const isRedacted = (text: string): boolean =>
    new RegExp(PEM_TRUNCATED.source).test(text);

  test("keeps a header in a record away from a path", () => {
    const note = JSON.stringify(REDIRECTED_NOTE);
    expect(note.length).toBeGreaterThan(256);
    expect(isRedacted(`${header("PGP ")}${KEY_PATH}`)).toBe(true);
    expect(isRedacted(`${header("PGP ")}${note}${KEY_PATH}`)).toBe(false);
    expect(isRedacted(`${header("PGP ")}${note}Version:`)).toBe(false);
  });

  test("holds nothing that reads as key text and is left as it is", () => {
    const note = JSON.stringify(REDIRECTED_NOTE);
    expect(note).not.toMatch(/[A-Za-z0-9+/]{16}/);
    expect(note).not.toMatch(
      /(?:Version|Comment|Hash|Charset|Proc-Type|DEK-Info):/,
    );
    expect(
      JSON.parse(evidenceJson([header("PGP "), REDIRECTED_NOTE]))[1],
    ).toEqual(REDIRECTED_NOTE);
  });
});

describe("a private key header in a record", () => {
  const cases = KINDS.flatMap((kind) =>
    [...PATHS, "missing.sh", "folder"].flatMap((path) =>
      [
        `cat ${kind.trim()}.sh | ssh h1 bash < ${path}`,
        `cat ${kind.trim()}.sh | ssh h1 bash < ${path}; cat z.sh | ssh h2 bash`,
        `cat z.sh | ssh h2 bash; cat ${kind.trim()}.sh | ssh h1 bash < ${path}`,
        `cat z.sh | ssh h0 bash; cat ${kind.trim()}.sh | ssh h1 bash < ${path}; cat z.sh | ssh h2 bash`,
        `ssh h1 'grep "${header(kind)}" f; bash' < ${path}; cat z.sh | ssh h2 bash`,
      ].map((command) => ({ command, path })),
    ),
  );

  test.each(cases)(
    "$command keeps every record and lists the file",
    async ({ command, path }) => {
      const { text, audit } = await enrich(command);
      const { records, redirected } = split(text);
      const plain = await enrich(command.replace(` < ${path}`, ""));
      expect(
        unmarked(records).map(({ signals: _signals, ...record }) => record),
      ).toEqual(
        split(plain.text).records.map(
          ({ signals: _signals, ...record }) => record,
        ),
      );
      const exists = PATHS.includes(path);
      const shown = exists
        ? HELD_BACK
        : { status: "unavailable", reason: expect.any(String) };
      expect(redirected).toEqual([
        {
          kind: "ssh-redirected-stdin",
          call: expect.any(Number),
          source: "file",
          path: expect.any(String),
          ...shown,
        },
      ]);
      expect(text).not.toContain("redirected-text");
      const own = audit.find(({ destination }) => destination === "h1");
      expect([own, ...(own?.otherStdin ?? [])].at(-1)).toMatchObject({
        stdinSource: join(directory, path),
        stdinStatus: shown.status,
        stdinReason: shown.reason,
      });
    },
  );

  const PLACES: Array<[string, string]> = [
    ["the pipe", "cat header | ssh h1 bash"],
    ["the remote command", `ssh h1 'echo "${header("RSA ")}"; bash'`],
    ["another command", `echo '${header("")}'; ssh h1 bash`],
    ["an END marker", `echo '${header("EC ", "END")}'; ssh h1 bash`],
    ["another path", `ssh h1 bash < '${header("OPENSSH ")}'`],
    ["the destination", `ssh 'h${header("DSA ")}' bash`],
  ];
  const splits = PLACES.flatMap(([place, call]) =>
    PATHS.flatMap((path) =>
      ["", "; cat z.sh | ssh h2 bash"].map((next) => ({
        place,
        path,
        calls: next === "" ? 1 : 2,
        command: `${call} < ${path}${next}`,
      })),
    ),
  );

  test.each(splits)(
    "$place, $path, $calls call(s): no part of a key body is in the text",
    async ({ command, path }) => {
      await write("header", `${header("PGP ")}\n`);
      try {
        for (const lines of Object.values(BODIES)) {
          await write(path, `${lines.join("\n")}\n`);
          const { text } = await enrich(command);
          const parts = lines
            .map((line) => line.replace(/^\d+ {2}|^# |\r$/g, ""))
            .filter((line) => line !== "");
          expect(parts.filter((part) => text.includes(part))).toEqual([]);
          expect(split(text).redirected.at(-1)).toMatchObject(HELD_BACK);
        }
      } finally {
        await write(path, SCRIPT);
      }
    },
  );

  test("a file that is blocked keeps its reason and loses its size", async () => {
    await write("token.sh", `password="${"x".repeat(12)}"\n`);
    const { redirected } = split(
      (await enrich("cat PGP.sh | ssh h1 bash < token.sh < <(gen)")).text,
    );
    expect(redirected).toEqual([
      {
        kind: "ssh-redirected-stdin",
        call: 1,
        source: "file",
        path: expect.stringContaining("token.sh"),
        status: "blocked",
        reason: "possible literal credential or private key",
      },
      {
        kind: "ssh-redirected-stdin",
        call: 1,
        status: "unresolved",
        reason: "the redirection into ssh does not name a file",
      },
    ]);
  });

  test("files after a header with key text are counted, not listed", async () => {
    await write("cut.key", `${header("PGP ")}\n${LINES.join("\n")}\n`);
    const piped = "cat cut.key | ssh h1 bash";
    const { text, audit } = await enrich(`${piped} < deploy.sh < z.sh`);
    expect(text).toBe(
      `${(await enrich(piped)).text}\n<ssh_redirections_not_shown count="2" />`,
    );
    expect(audit[0]?.otherStdin).toEqual([
      {
        stdinStatus: "truncated",
        stdinReason: "redirections into ssh that the evidence does not show: 2",
      },
    ]);
  });
});

test("a key that is written as the target of a redirection is not shown", async () => {
  const key = [header("RSA "), ...LINES, header("RSA ", "END")].join("\n");
  const parts = [key, `/x/${key}`, `$\{X:-${key}}`, LINES.join("\n") + key];
  for (const target of [...parts, `${header("RSA ")}\n${LINES.join("\n")}`])
    for (const command of [
      `ssh h 'cat > .ssh/k' < "${target}"`,
      `ssh h cat < z.sh < "${target}"`,
      `ssh a bash <<'E'\nssh h cat < "${target}"\nE`,
    ]) {
      const { text, audit } = await enrich(command);
      const all = `${text}${JSON.stringify(audit)}`;
      expect(LINES.filter((line) => all.includes(line))).toEqual([]);
      expect(all).toContain("[REDACTED:pem]");
    }
});

describe("a file that is blocked for its content", () => {
  const SENSITIVE = {
    status: "blocked",
    reason: "possible literal credential or private key",
  };
  const HEADERS: Array<[string, string]> = [
    ["RSA", header("RSA ")],
    ["EC", header("EC ")],
    ["OPENSSH", header("OPENSSH ")],
    ["plain", header("")],
    // The evidence does not tell a credential from a key.
    ["credential", `password="${"x".repeat(12)}"`],
  ];
  const cases = HEADERS.flatMap(([name, text]) =>
    [
      "cat header | ssh h1 bash < body",
      "cat header | ssh h1 bash; ssh h2 bash < body",
      "ssh h2 bash < body; cat header | ssh h1 bash",
      "ssh h1 bash < header < body",
      "ssh h1 bash < body < header",
      "ssh h1 bash < header; ssh h2 bash < body",
      "ssh h2 bash < body; ssh h1 bash < header",
      "cat z.sh | ssh h1 bash < body < body < z.sh < header",
    ].map((command) => ({ name, text, command })),
  );

  test.each(cases)(
    "$name in $command: no redirected content is shown",
    async ({ text: headerText, command }) => {
      await write("header", `${headerText}\n`);
      const plain = await enrich(command.replaceAll(/ < [^\s;]+/g, ""));
      for (const lines of Object.values(BODIES)) {
        await write("body", `${lines.join("\n")}\n`);
        const { text, audit } = await enrich(command);
        expect(lines.filter((line) => line && text.includes(line))).toEqual([]);
        const { records, redirected } = split(text);
        const ofRecord = ({ signals: _signals, ...record }: Entry): unknown =>
          record;
        expect(unmarked(records).map(ofRecord)).toEqual(
          split(plain.text).records.map(ofRecord),
        );
        for (const entry of redirected) {
          const isHeader = entry.path?.endsWith("header") === true;
          const shown = isHeader ? SENSITIVE : HELD_BACK;
          expect(entry).toEqual({
            kind: "ssh-redirected-stdin",
            call: expect.any(Number),
            source: "file",
            path: expect.any(String),
            ...shown,
            ...(command.includes("< body < body") &&
            entry.path?.endsWith("body")
              ? { times: 2 }
              : {}),
          });
        }
        const sources = audit.flatMap((one) => [
          one,
          ...(one.otherStdin ?? []),
        ]);
        expect(
          sources.find(({ stdinSource }) => stdinSource?.endsWith("/body")),
        ).toMatchObject({
          stdinStatus: HELD_BACK.status,
          stdinReason: HELD_BACK.reason,
        });
      }
    },
  );

  test("a file with a marker of another kind holds back the ones before it", async () => {
    await write("body", `${LINES.join("\n")}\n`);
    const { redirected } = split(
      (await enrich("ssh h1 bash < body; ssh h2 bash < PGP.sh < z.sh")).text,
    );
    expect(redirected.map(({ reason }) => reason)).toEqual([
      HELD_BACK.reason,
      "private key marker",
      HELD_BACK.reason,
    ]);
  });

  test.each([
    "ssh h bash <<E",
    "ssh $(cat h) bash <<E",
    "autossh h bash <<E",
    "{ ssh h bash; } <<E",
    "(cat <<E; ls) | ssh h bash",
  ])("%s: a file on the far side counts too and is not shown", async (line) => {
    await write("header", `${header("RSA ")}\n`);
    const reasonsWith = async (file: string): Promise<unknown[]> => {
      const inside = `${line}\nssh h2 bash < ${file}\nE`;
      const all = [
        `ssh h1 bash < p.sh\n${inside}`,
        `${inside}\nssh h1 bash < p.sh`,
      ];
      const texts = await Promise.all(all.map((command) => enrich(command)));
      return texts.map(({ text }) =>
        Object.fromEntries(
          split(text).redirected.map(({ path, reason, content }) => [
            path?.split("/").at(-1),
            reason ?? content,
          ]),
        ),
      );
    };
    const both = (entry: object): object[] => [entry, entry];
    expect(await reasonsWith("header")).toEqual(
      both({ header: FAR_SIDE, "p.sh": HELD_BACK.reason }),
    );
    expect(await reasonsWith("PGP.sh")).toEqual(
      both({ "PGP.sh": FAR_SIDE, "p.sh": HELD_BACK.reason }),
    );
    expect(await reasonsWith("z.sh")).toEqual(
      both({ "z.sh": FAR_SIDE, "p.sh": "echo from-p\n" }),
    );
  });

  test("it counts also where it is only counted itself", async () => {
    await write("header", `${header("RSA ")}\n`);
    await write("body", `${LINES.join("\n")}\n`);
    await write("big.sh", "echo hello world\n".repeat(3000));
    const { text } = await enrich(
      "ssh h bash < body < big.sh < header",
      24_000,
    );
    expect(LINES.filter((line) => text.includes(line))).toEqual([]);
  });

  test("it counts also where its own entry does not fit", async () => {
    await write("header", `${header("RSA ")}\n`);
    await write("body", `${LINES.join("\n")}\n`);
    const fits = (await enrich("ssh h1 bash < body")).text.length;
    const seen = new Set<string>();
    for (let max = fits - 900; max < fits + 400; max += 10) {
      const { text, audit } = await enrich("ssh h1 bash < body < header", max);
      const [json = "", count = ""] = text.split("\n<");
      const [entry] = split(json).redirected;
      seen.add(`${entry?.status ?? "none"}${count === "" ? "" : ", counted"}`);
      expect(json.length).toBeLessThanOrEqual(max + "SSH_ANALYSIS\n".length);
      expect(audit[0]?.stdinStatus).toBe(entry?.status ?? "truncated");
    }
    expect(seen).toContain("blocked, counted");
    expect(seen).toContain("blocked");
  });

  test.each([
    "cat .env | ssh h1 bash < deploy.sh",
    "ssh h1 bash < deploy.sh < .env",
    "ssh h1 bash < .env < deploy.sh",
    "ssh h1 bash < deploy.sh < /etc/hosts < missing.sh < folder",
  ])("%s: a file blocked for its path holds nothing back", async (command) => {
    const { redirected } = split((await enrich(command)).text);
    expect(redirected).toContainEqual(
      expect.objectContaining({ status: "included", content: SCRIPT }),
    );
  });
});

test.each(PATHS)(
  "without a header the script in %s is shown in full",
  async (path) => {
    const { text, audit } = await enrich(
      `cat p.sh | ssh h1 bash < ${path}; cat z.sh | ssh h2 bash`,
    );
    expect(split(text).redirected[0]).toMatchObject({
      status: "included",
      content: SCRIPT,
    });
    expect(audit[0]?.otherStdin?.[0]?.stdinStatus).toBe("included");
  },
);
