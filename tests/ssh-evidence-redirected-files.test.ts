// biome-ignore-start lint/suspicious/noTemplateCurlyInString: shell text
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import * as fsPromises from "node:fs/promises";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  enrichSshEvidence,
  type SshEnrichmentResult,
} from "../src/modules/evidence/ssh/ssh-evidence.ts";
import { request } from "./helpers.ts";

/** In every file, so that no text shows any of its content. */
const CONTENT = "echo CONTENT https://content.test\n";
let directory = "";

beforeAll(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "ssh-redirected-")));
  await mkdir(join(directory, "sub"));
  for (const path of ["p.sh", "p2.sh", "sub/q.sh", ".env"])
    await writeFile(join(directory, path), CONTENT);
  await symlink(join(directory, ".env"), join(directory, "link"));
  await symlink("/etc/hosts", join(directory, "outside"));
});

afterAll(async () => {
  await rm(directory, { recursive: true });
});

function enrich(
  command: string,
  maxChars: number = 24_000,
): Promise<SshEnrichmentResult> {
  return enrichSshEvidence(
    request({ patterns: [command], metadata: { command } }),
    directory,
    directory,
    maxChars,
  );
}

/** The files the evidence lists as `call path status`, which the audit has to
 *  hold too, and the signal of the first ssh. */
async function listedIn(
  command: string,
): Promise<{ runs: boolean; files: string[] }> {
  const { text, audit } = await enrich(command);
  const [, section = ""] = text.split("\nSSH_REDIRECTED_FILES\n");
  const files = [...section.matchAll(/^\{\n[\s\S]*?^\}$/gm)]
    .map(([entry]) => JSON.parse(entry))
    .map(({ call, path, status }) => `${call} ${short(path)} ${status}`);
  const audited = audit.flatMap(({ redirectedFiles = [] }, index) =>
    redirectedFiles.map(
      ({ path, status }) => `${index + 1} ${short(path)} ${status}`,
    ),
  );
  expect(audited).toEqual(files);
  return { runs: /"executesStdin": (\w+)/.exec(text)?.[1] === "true", files };
}

const short = (path: string): string => path.replace(`${directory}/`, "");

describe("a file redirected into ssh is listed with what is at its path", () => {
  test.each([
    ["ssh h bash < p.sh", ["1 p.sh present"]],
    ["ssh h bash 0<p.sh", ["1 p.sh present"]],
    ["< p.sh ssh h bash", ["1 p.sh present"]],
    ["ssh h < p.sh > out", ["1 p.sh present"]],
    ["cd sub && ssh h bash < q.sh", ["1 sub/q.sh present"]],
    ["ssh h bash < p.sh <<< ls", ["1 p.sh present"]],
    ["ssh h bash < p.sh < /dev/null", ["1 p.sh present"]],
    ["ssh h bash < p.sh < p2.sh < p.sh", ["1 p.sh present", "1 p2.sh present"]],
    ["cat p2.sh | ssh h bash < p.sh", ["1 p.sh present"]],
    ["ssh $(cat host) bash < p.sh", ["1 p.sh present"]],
    ['ssh "$(cat host)" bash < p.sh', ["1 p.sh present"]],
    [`ssh h ${"$(a) ".repeat(500)}bash < p.sh`, ["1 p.sh present"]],
    ["bash <<E\nssh h bash < p.sh\nE", ["1 p.sh present"]],
    ["ssh h bash < missing.sh", ["1 missing.sh missing"]],
    ["ssh h bash < .env", ["1 .env blocked"]],
    ["ssh h bash < link", ["1 link blocked"]],
    ["ssh h bash < outside", ["1 outside blocked"]],
    ["ssh h bash < /etc/hosts", ["1 /etc/hosts blocked"]],
    ["ssh h bash < sub", ["1 sub unavailable"]],
    ["ssh h bash < p.sh/x", ["1 p.sh/x unavailable"]],
    ["ssh h bash < $FILE", ["1 $FILE unresolved"]],
    ["ssh h bash < ~/p.sh", ["1 ~/p.sh unresolved"]],
    ["cd a b && ssh h bash < p.sh", ["1 p.sh unresolved"]],
    // Written right after another redirection.
    ["ssh h bash > log<p.sh", ["1 p.sh present"]],
    ["ssh h bash 2> /dev/null<p.sh", ["1 p.sh present"]],
    ["ssh h bash > log< p.sh 2>&1", ["1 p.sh present"]],
    ['ssh h bash > "$LOG"<p.sh', ["1 p.sh present"]],
    ["ssh h bash < p.sh>/dev/null", ["1 p.sh present"]],
    ["ssh h bash < p.sh<p2.sh>log", ["1 p.sh present", "1 p2.sh present"]],
    ["ssh h bash > log<$(pwd)/p.sh", ["1 $ unresolved"]],
    // After a `case` in a substitution.
    ["ssh h bash -s $(case $e in p) a;; esac) < p.sh", ["1 p.sh present"]],
    [
      "ssh h bash -s $(ls; case $e in p) case $f in q) ls;; esac;; esac) < p.sh",
      ["1 p.sh unresolved"],
    ],
    [
      "case $e in p) ssh h bash < p.sh;; q) ssh h2 bash < p2.sh;; esac",
      ["1 p.sh present", "2 p2.sh present"],
    ],
  ])("%s", async (command, files) => {
    expect(await listedIn(command)).toEqual({ runs: true, files });
    const { text, audit, preflightDenial } = await enrich(command);
    const own = text.split("\nSSH_REDIRECTED_FILES\n")[1];
    expect(own).toContain("The content is not shown.");
    expect(`${own}${JSON.stringify(audit)}`).not.toMatch(/content\.test/i);
    expect(preflightDenial).toBeUndefined();
  });

  test.each([
    ["ssh h uptime > log< p.sh", ["1 p.sh present"]],
    // ssh may be an operand, or its stdin another one.
    ["grep ssh hosts < p.sh", ["1 p.sh present"]],
    ["flock l ssh h bash < p.sh", ["1 p.sh present"]],
    ["xargs ssh h bash < p.sh", ["1 p.sh present"]],
  ])("%s, without the signal", async (command, files) => {
    expect(await listedIn(command)).toEqual({ runs: false, files });
  });

  test.each([
    "ssh h bash <<< ls",
    "ssh h bash <<E\nls\nE",
    "ssh h bash < /dev/stdin",
    "ssh h bash < /dev/null",
    "ssh h bash < <(gen)",
    "ssh h bash <&3",
    "ssh -n h bash < p.sh",
    "ssh -o StdinNull=yes h bash < p.sh",
    "ssh h bash 3< p.sh",
    "ssh h bash > p.sh",
    "ssh h bash > 'a<p.sh'",
    "ssh h bash > a\\<p.sh",
  ])("%p lists none", async (command) => {
    const { text, audit } = await enrich(command);
    expect(text).not.toContain("REDIRECTED");
    expect(text).not.toContain("not_listed");
    expect(audit[0]).not.toHaveProperty("redirectedFiles");
    expect(audit[0]).not.toHaveProperty("executesStdin");
  });
});

describe("the redirected files and the rest of the evidence", () => {
  test("the records and what is known of a pipe stay as they are", async () => {
    const piped = "cat p.sh | ssh h bash; gen | ssh h2 'psql db'";
    const plain = await enrich(piped);
    const both = await enrich(piped.replaceAll(/(bash|db')/g, "$1 < p2.sh"));
    expect(plain.text).toContain("CONTENT");
    expect(both.text).toStartWith(`${plain.text}\nSSH_REDIRECTED_FILES\n`);
    const redirectedFiles = [
      { path: join(directory, "p2.sh"), status: "present" },
    ];
    expect(both.audit).toEqual([
      { ...plain.audit[0], executesStdin: true, redirectedFiles },
      { ...plain.audit[1], executesStdin: false, redirectedFiles },
    ] as SshEnrichmentResult["audit"]);
  });

  test("a missing piped file is denied as before", async () => {
    const result = await enrich("cat missing.sh | ssh h bash < p.sh");
    expect(result.preflightDenial).toContain(join(directory, "missing.sh"));
  });

  test("files that do not fit are counted and shorten no record", async () => {
    const command = `cat p.sh | ssh h bash${" < p.sh < p2.sh < x".repeat(3)}`;
    const records = (await enrich("cat p.sh | ssh h bash")).text;
    const full = (await enrich(command)).text;
    const seen = new Set<number>();
    for (let max = 1; max <= full.length; max += 7) {
      const { text, audit } = await enrich(command, max);
      const listed = audit[0]?.redirectedFiles?.length ?? 0;
      seen.add(listed);
      const [shown = "", count] = text.split(
        "\n<ssh_redirected_files_not_listed",
      );
      expect(count).toBe(
        listed === 3 ? undefined : ` count="${3 - listed}" />`,
      );
      if (max < records.length) continue;
      expect(shown).toStartWith(records);
      expect(shown.length).toBeLessThanOrEqual(max + "SSH_ANALYSIS\n".length);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
  });

  test("the paths hold no credential", async () => {
    const value = ["abcdef", "1234567890", "XYZ"].join("");
    const { text, audit } = await enrich(
      `ssh h bash < "$(curl -H 'Authorization: Bearer ${value}' u)" < 'token=${value}/x'`,
    );
    expect(JSON.stringify([text, audit])).not.toContain(value);
    expect(audit[0]?.redirectedFiles).toHaveLength(2);
  });

  test("a key written as the target of a redirection is not shown", async () => {
    const body = "aB3dE5gH7jK9mN1pQ3sT5vW7yZ".repeat(2);
    const header = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    for (const target of [`"${header}\n${body}"`, `"${header}" < ${body}`]) {
      const { text, audit } = await enrich(`ssh h bash < ${target}`);
      expect(JSON.stringify([text, audit])).not.toContain(body);
      expect(text).toContain("ssh_redirected_files_not_listed");
    }
  });
});

test("no file is opened, and the paths looked up are limited", async () => {
  const open = spyOn(fsPromises, "open");
  const lookup = spyOn(fsPromises, "realpath");
  try {
    const paths = Array.from({ length: 3000 }, (_, at) => ` </a${at}`).join("");
    const { audit, text } = await enrich(`ssh h bash${paths}`, 1_000_000);
    expect(audit[0]?.redirectedFiles).toHaveLength(32);
    expect(text).toEndWith('_not_listed count="2968" />');
    expect(lookup.mock.calls.length).toBeLessThan(40);
    const long = ` < ${"d/".repeat(500)}`;
    const many = [1, 2, 3, 4, 5].map((at) => `${long}${at}`).join("");
    const wide = await enrich(`ssh h bash${many}`, 1_000_000);
    expect(wide.audit[0]?.redirectedFiles).toHaveLength(3);
    expect(wide.text.split("\nSSH_REDIRECTED_FILES")[1]?.length).toBeLessThan(
      4_100,
    );
    await enrich("ssh h bash < p.sh");
    expect(open).not.toHaveBeenCalled();
  } finally {
    open.mockRestore();
    lookup.mockRestore();
  }
});
// biome-ignore-end lint/suspicious/noTemplateCurlyInString: shell text
