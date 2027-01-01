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
import type { RedirectedFile } from "../src/modules/evidence/ssh/ssh-redirected-files.ts";
import { request } from "./helpers.ts";

/** In every file, so that no text shows any of its content. */
const CONTENT = "echo CONTENT https://content.test\n";
let directory = "";

beforeAll(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "ssh-redirected-")));
  await mkdir(join(directory, "sub/deep"), { recursive: true });
  for (const path of ["p.sh", "p2.sh", "sub/q.sh", "a=b.sh", ".env"])
    await writeFile(join(directory, path), CONTENT);
  await symlink(join(directory, ".env"), join(directory, "link"));
  await symlink("/etc/hosts", join(directory, "outside"));
  await symlink(join(directory, "sub/deep"), join(directory, "to-deep"));
  await symlink("/dev", join(directory, "to-dev"));
  await symlink("to-dev/null", join(directory, "to-null"));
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
    .map(({ call, path, status }) => `${call} ${path} ${status}`);
  const audited = audit.flatMap(({ redirectedFiles = [] }, index) =>
    redirectedFiles.map(({ path, status }) => `${index + 1} ${path} ${status}`),
  );
  expect(audited).toEqual(files);
  return { runs: /"executesStdin": (\w+)/.exec(text)?.[1] === "true", files };
}

describe("a file redirected into ssh is listed with what is at its path", () => {
  test.each([
    ["ssh h bash < p.sh", ["1 p.sh present"]],
    ["ssh h bash 0<p.sh", ["1 p.sh present"]],
    ["< p.sh ssh h bash", ["1 p.sh present"]],
    ["ssh h < p.sh > out", ["1 p.sh present"]],
    ["cd sub && ssh h bash < q.sh", ["1 q.sh present"]],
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
    ["ssh h bash < p.sh/x", ["1 p.sh/x missing"]],
    ["ssh h bash < $FILE", ["1 $FILE unresolved"]],
    ["ssh h bash < ~/p.sh", ["1 ~/p.sh unresolved"]],
    ["cd a b && ssh h bash < p.sh", ["1 p.sh unresolved"]],
    ["cd $DIR && ssh h bash < p.sh", ["1 p.sh unresolved"]],
    // Written right after another redirection.
    ["ssh h bash > log<p.sh", ["1 p.sh present"]],
    ["ssh h bash 2> /dev/null<p.sh", ["1 p.sh present"]],
    ["ssh h bash > log< p.sh 2>&1", ["1 p.sh present"]],
    ['ssh h bash > "$LOG"<p.sh', ["1 p.sh present"]],
    ["ssh h bash < p.sh>/dev/null", ["1 p.sh present"]],
    ["ssh h bash < p.sh<p2.sh>log", ["1 p.sh present", "1 p2.sh present"]],
    // The digit at the end of a quoted name is no descriptor.
    ['ssh h bash < "run.sh2">>log', ["1 run.sh2 missing"]],
    ["ssh h bash > log<$(pwd)/p.sh", ["1 <not shown> unresolved"]],
    ["ssh h bash < p.sh > >(tee log)", ["1 p.sh present"]],
    ["ssh h bash < p.sh > $(pwd)/log", ["1 p.sh present"]],
    ["ssh h bash < ./p.sh", ["1 ./p.sh present"]],
    ["ssh h bash < sub/../p.sh", ["1 sub/../p.sh present"]],
    // The shell opens the file before `env` changes the directory.
    ["env -C sub ssh h bash < p.sh", ["1 p.sh present"]],
    ["env -C sub ssh h bash < q.sh", ["1 q.sh missing"]],
    // A `..` after a link leaves the folder the link leads to.
    ["ssh h bash < to-deep/../q.sh", ["1 to-deep/../q.sh present"]],
    ["ssh h bash < to-deep/../p.sh", ["1 to-deep/../p.sh missing"]],
    ["cd to-deep && ssh h bash < ../q.sh", ["1 ../q.sh present"]],
    ["cd to-deep && ssh h bash < ../p.sh", ["1 ../p.sh missing"]],
    ["ssh h bash < none/../p.sh", ["1 none/../p.sh missing"]],
    ["ssh h bash < p.sh/", ["1 p.sh/ missing"]],
    ["ssh h bash < p.sh/.", ["1 p.sh/. missing"]],
    ["ssh h bash < 'a b, c@1-2%+.sh'", ["1 a b, c@1-2%+.sh missing"]],
    ["cd 'a=b' && ssh h bash < p.sh", ["1 p.sh missing"]],
    ['cd "$(git root)" && ssh h bash < p.sh', ["1 p.sh unresolved"]],
    // Looked up, but not written out: it holds another character, or the
    // command writes it in another way.
    ["ssh h bash < a=b.sh", ["1 <not shown> present"]],
    ["ssh h bash < 'a b, c@1=2%+:.sh'", ["1 <not shown> missing"]],
    ["ssh h bash < p\\.sh", ["1 <not shown> present"]],
    ["ssh h bash < p'.sh'", ["1 <not shown> present"]],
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

  // The shell may open another file, or none.
  test.each([
    "p[1].sh",
    "*.sh",
    "$DIR/p.sh",
    "$1",
    "~/p.sh",
    "~user/p.sh",
    "/dev/tcp/127.0.0.1/1",
    "/dev/udp/127.0.0.1/1",
    "/dev/fd/3",
    "/DEV/fd/3",
    "/dev/../etc/hosts",
    "//dev/fd/3",
    "/proc/self/fd/3",
  ])("%s is not one plain path", async (target) => {
    const { files } = await listedIn(`ssh h bash < ${target}`);
    expect(files).toEqual([`1 ${target} unresolved`]);
  });

  test.each([
    ['"p[1].sh"', "p[1].sh"],
    [`${"../".repeat(12)}dev/fd/3`, `${"../".repeat(12)}dev/fd/3`],
    ["to-dev/fd/9", "to-dev/fd/9"],
    ["to-null", "to-null"],
    ["p?.sh", "<not shown>"],
    ["=p.sh", "<not shown>"],
    ["p(1|2).sh", "<not shown>"],
    ["p.sh(N)", "<not shown>"],
    ["{p,q}.sh", "<not shown>"],
    ['"$(pwd)/p.sh"', "<not shown>"],
    ["`pwd`/p.sh", "<not shown>"],
    ["${DIR}/p.sh", "<not shown>"],
    ['"p\nq.sh"', "<not shown>"],
    ["''", "<not shown>"],
  ])("%s is not one plain path, shown as %s", async (target, shown) => {
    const { files } = await listedIn(`ssh h bash < ${target}`);
    expect(files).toEqual([`1 ${shown} unresolved`]);
  });

  test.each([
    ["ssh h uptime > log< p.sh", ["1 p.sh present"]],
    // ssh may be an operand, or its stdin another one.
    ["grep ssh hosts < p.sh", ["1 p.sh present"]],
    ["flock l ssh h bash < p.sh", ["1 p.sh present"]],
    ["xargs ssh h bash < p.sh", ["1 p.sh present"]],
    // `-W` sends stdin to the address, also when nothing runs over there.
    ["ssh -W db:22 h < p.sh", ["1 p.sh present"]],
    ["ssh -N -W db:22 h < p.sh", ["1 p.sh present"]],
    ["ssh -NW db:22 h < p.sh", ["1 p.sh present"]],
    ["ssh h -W db:22 -o SessionType=none < p.sh", ["1 p.sh present"]],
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
    "ssh -N h bash < p.sh",
    "ssh -o SessionType=none h bash < p.sh",
    "ssh -n -W db:22 h < p.sh",
    "ssh -f -N -W db:22 h < p.sh",
    "ssh -W db:22 -o StdinNull=yes h < p.sh",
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
    const redirectedFiles: RedirectedFile[] = [
      { path: "p2.sh", status: "present" },
    ];
    const [first, second] = plain.audit;
    if (first === undefined || second === undefined)
      throw new Error("two ssh records expected");
    expect(both.audit).toEqual([
      { ...first, executesStdin: true, redirectedFiles },
      { ...second, executesStdin: false, redirectedFiles },
    ]);
  });

  test("a missing piped file is denied as before", async () => {
    const result = await enrich("cat missing.sh | ssh h bash < p.sh");
    expect(result.preflightDenial).toContain(join(directory, "missing.sh"));
  });

  test("files that do not fit are counted and shorten no record", async () => {
    const piped = "cat p.sh | ssh h bash";
    const records = (await enrich(piped)).text;
    const seen = new Set<number>();
    for (let count = 1; count <= 40; count += 1) {
      const paths = Array.from({ length: count }, (_, at) => ` < /a${at}`);
      const { text, audit } = await enrich(piped + paths.join(""));
      const listed = audit[0]?.redirectedFiles?.length ?? 0;
      seen.add(listed);
      expect(text).toStartWith(`${records}\n`);
      expect(text.length).toBeLessThanOrEqual(records.length + 2_000);
      const left = `_not_listed count="${count - listed}" />`;
      if (listed === count) expect(text).not.toContain("_not_listed");
      else expect(text).toEndWith(left);
    }
    expect(Math.max(...seen)).toBeGreaterThan(15);
  });

  const VALUE = ["abcdef", "1234567890", "XYZ"].join("");
  const KEY = ["AKIA", "ABCDEFGHIJ234567"].join("");
  test.each([
    `https://bob:${VALUE}@h.test/x.sh`,
    `s3://${VALUE}@bucket/x.sh`,
    `postgres://bob:${VALUE}@h.test/db`,
    `https://h.test/x.sh?access_token=${VALUE}`,
    `https://h.test/x.sh?sig=${VALUE}`,
    `-u admin:${VALUE}`,
    `curl --user admin:${VALUE} h.test`,
    `$(curl -s -u admin:${VALUE} https://h.test/x)`,
    `\`curl -u admin:${VALUE} h.test\``,
    `\${X:-${VALUE}}`,
    `$(ssh db 'cat ${VALUE}')`,
    `DB_PASSWORD=${VALUE} psql`,
    `token=${VALUE}/x`,
    KEY,
    ["ghp_", VALUE, VALUE].join(""),
  ])("%s is shown neither in a path nor in its directory", async (secret) => {
    const value = secret.includes(VALUE) ? VALUE : secret;
    for (const command of [
      `ssh h bash < "${secret}"`,
      `ssh h bash < "sub/${secret}/p.sh"`,
      `cd "${secret}" && ssh h bash < p.sh`,
      `cd "sub/${secret}/x" && ssh h bash < ./p.sh`,
    ]) {
      const { text, audit } = await enrich(command);
      const [, section] = text.split("\nSSH_REDIRECTED_FILES\n");
      expect(audit[0]?.redirectedFiles).toHaveLength(1);
      expect(section).toContain('"path": ');
      expect(JSON.stringify([section, audit])).not.toContain(value);
    }
  });

  test.each([
    `ssh h bash < x"${KEY}"`,
    `ssh h bash < "${KEY}"_prod.sh`,
    `ssh h bash < "$DIR"${KEY}`,
    `ssh h bash < my"Bearer ${VALUE}"`,
    `ssh h bash < "bob:${VALUE}@h.test/x.sh"`,
    `ssh h bash < "//bob:${VALUE}@h.test/x"`,
    `ssh h bash < "h.test/x?sig=${VALUE}"`,
    `ssh h bash < "PGPASSWORD=${VALUE} psql"`,
    `echo "token=${VALUE}" && ssh h bash < "token=${VALUE}"`,
    // A value that goes on after a tab or a line break.
    `PASSWORD=hunter2hunter2<\tAbcdef1234567890XYZ ssh h bash`,
    "ssh h bash token=ab<\\\nAbcdef1234567890XYZ",
    "TOKEN=x\n<deploy.sh ssh h bash",
    // The letters of an escape in the serialised command are no name.
    'ssh h bash < n"foo"\nfoo',
    'ssh h bash < t"foo"\tfoo',
    'ssh h bash < u001b"foo"; echo \u001bfoo',
  ])("%s: the list does not show what the command hides", async (command) => {
    expect((await listedIn(command)).files).toEqual([
      expect.stringMatching(/^1 <not shown> \w+$/),
    ]);
  });

  test("an ordinary name is shown next to a credential", async () => {
    const command = `PASSWORD=${VALUE}\nTOKEN=${KEY} ssh h bash <\tp.sh`;
    expect((await listedIn(command)).files).toEqual(["1 p.sh present"]);
  });

  test("the session directory may hold any character", async () => {
    const own = join(directory, "it's (a=b): -c?");
    const linked = join(directory, "linked (a=b)");
    await mkdir(join(own, "in"), { recursive: true });
    await writeFile(join(own, "in/p.sh"), CONTENT);
    await symlink(own, linked);
    const command = "cd in && ssh h bash < p.sh < p2.sh";
    for (const session of [own, linked]) {
      const { audit } = await enrichSshEvidence(
        request({ patterns: [command], metadata: { command } }),
        session,
        session,
        24_000,
      );
      expect(audit[0]?.redirectedFiles).toEqual([
        { path: "p.sh", status: "present" },
        { path: "p2.sh", status: "missing" },
      ]);
    }
  });

  test("a directory is not written out, and a path as in the command", async () => {
    for (const name of [
      "token=",
      "Bearer ",
      `x"${KEY}"`,
      `$X/a;echo ${VALUE}`,
    ]) {
      const { files } = await listedIn(`cd "${name}"; ssh h bash < ${VALUE}`);
      expect(files.join()).toStartWith(`1 ${VALUE} `);
    }
  });

  test.each([
    [
      "a very long word",
      `cd $X/${"token".repeat(80_000)} && ssh h bash < p.sh`,
    ],
    [
      "short lines, one word when they are serialised",
      `cd $X && ssh h bash < p.sh <<E\nx://a\n${"a:b:c:d:e\n".repeat(8_000)}E`,
    ],
  ])(
    "%s: the command is not redacted and shows no path",
    async (_, command) => {
      const started = performance.now();
      const { files } = await listedIn(command);
      expect(files).toEqual(["1 <not shown> unresolved"]);
      expect(performance.now() - started).toBeLessThan(3_000);
    },
  );

  test("a long script with spaces in its lines keeps the names", async () => {
    const lines = "x://a:b echo one two\n\tcp a b\n".repeat(3_000);
    const { files } = await listedIn(`ssh h bash < p.sh <<E\n${lines}E`);
    expect(files).toEqual(["1 p.sh present"]);
  });

  test("a path too long to open is not looked up", async () => {
    const longest = `${"./".repeat(509)}/p.sh`;
    const wide = `${"é/../".repeat(180)}p.sh`;
    expect(Buffer.byteLength(longest)).toBe(1_023);
    for (const [path, listed] of [
      [longest, `1 ${longest} present`],
      [`/${longest}`, `1 /${longest} unresolved`],
      [`./${longest}`, "1 <not shown> unresolved"],
      [wide, `1 ${wide} unresolved`],
    ] as const) {
      const { files } = await listedIn(`ssh h bash < ${path}`);
      expect(files).toEqual([listed]);
    }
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
    const listed = audit[0]?.redirectedFiles?.length ?? 0;
    expect(text).toEndWith(`_not_listed count="${3000 - listed}" />`);
    // Two lookups for each of the 32 paths looked up, two for the session and
    // worktree, and up to 6 for each temp folder: its parent and OpenCode's own
    // folders.
    expect(lookup.mock.calls.length).toBeLessThan(80);
    await enrich("ssh h bash < p.sh");
    expect(open).not.toHaveBeenCalled();
  } finally {
    open.mockRestore();
    lookup.mockRestore();
  }
});
// biome-ignore-end lint/suspicious/noTemplateCurlyInString: shell text
