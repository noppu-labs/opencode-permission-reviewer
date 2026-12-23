import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import * as fsPromises from "node:fs/promises";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  enrichSshEvidence,
  type SshEnrichmentResult,
} from "../src/modules/evidence/ssh/ssh-evidence.ts";
import { request } from "./helpers.ts";

let directory = "";

beforeAll(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "approval-reviewer-ssh-input-")),
  );
  await writeFile(join(directory, "p.sh"), "echo from-p\n");
  await writeFile(join(directory, "binary"), Buffer.from([0, 1, 2, 3]));
  await writeFile(join(directory, ".env"), "A=1\n");
  await mkdir(join(directory, "sub"));
  await writeFile(join(directory, "sub", "q.sh"), "echo from-q\n");
});

afterAll(async () => {
  await rm(directory, { recursive: true });
});

function enrich(command: string): Promise<SshEnrichmentResult> {
  return enrichSshEvidence(
    request({ patterns: [command], metadata: { command } }),
    directory,
    directory,
    24_000,
  );
}

describe("a file redirected into ssh", () => {
  test.each([
    ["ssh h bash < p.sh", "p.sh", "echo from-p"],
    ["ssh h bash 0<p.sh", "p.sh", "echo from-p"],
    ["< p.sh ssh h bash", "p.sh", "echo from-p"],
    ["ssh h < p.sh > out", "p.sh", "echo from-p"],
    ["cd sub && ssh h bash < q.sh", "sub/q.sh", "echo from-q"],
    ["ssh h bash < p.sh <<< ls", "p.sh", "echo from-p"],
    ["ssh h bash < p.sh < /dev/null", "p.sh", "echo from-p"],
    ["ssh h bash < p.sh < /dev/stdin", "p.sh", "echo from-p"],
    ["ssh h bash <<E < p.sh\nls\nE", "p.sh", "echo from-p"],
    ["ssh $(cat host) bash < p.sh", "p.sh", "echo from-p"],
    ["ssh `cat host` bash < p.sh", "p.sh", "echo from-p"],
    ['ssh "$(cat host)" bash < p.sh', "p.sh", "echo from-p"],
    ["ssh `echo \\`hostname -f\\`` bash < p.sh", "p.sh", "echo from-p"],
    ["ssh -W db:22 h < p.sh", "p.sh", "echo from-p"],
    ["sshpass -p x ssh h bash < p.sh", "p.sh", "echo from-p"],
    ["bash <<E\nssh h bash < p.sh\nE", "p.sh", "echo from-p"],
    ["timeout $(t) ssh h bash < p.sh", "p.sh", "echo from-p"],
    ["X=$(a) ssh h bash < p.sh", "p.sh", "echo from-p"],
    ["f() { ssh h bash < p.sh; }", "p.sh", "echo from-p"],
    ["case x in (a) ssh h bash < p.sh;; esac", "p.sh", "echo from-p"],
  ])("%s is included", async (command, path, content) => {
    const result = await enrich(command);
    expect(result.audit[0]).toMatchObject({
      stdinSource: join(directory, path),
      stdinStatus: "included",
    });
    expect(result.text).toContain(content);
    expect(result.text).toContain('"stdinSignals"');
  });

  test.each([
    ["ssh h bash < missing.sh", "unavailable", /ENOENT|no such file/i],
    ["ssh h bash < binary", "blocked", /./],
    ["ssh h bash < .env", "blocked", /sensitive path/],
    ["ssh h bash < sub", "unavailable", /not a regular file/],
    ["ssh h bash < /etc/hosts", "blocked", /outside approved/],
    ["ssh h bash < $FILE", "unavailable", /not one literal path/],
    ["ssh h bash < ~/p.sh", "unavailable", /not one literal path/],
    ["cd a b && ssh h bash < p.sh", "unavailable", /absent or ambiguous/],
  ])("%s is reported and never denied", async (command, status, reason) => {
    const result = await enrich(command);
    expect(result.audit[0]?.stdinStatus).toBe(status);
    expect(result.audit[0]?.stdinReason).toMatch(reason);
    expect(result.preflightDenial).toBeUndefined();
  });

  test.each([
    "ssh h bash <<< ls",
    "ssh h bash <<E\nls\nE",
    "ssh h bash < /dev/stdin",
    "flock l ssh h bash <<< ls",
    "ssh -n h bash < p.sh",
    "ssh -o StdinNull=yes h bash < p.sh",
    "ssh -n h bash < <(gen)",
    "ssh h bash < /dev/null",
    "ssh h bash 3< p.sh",
    "ssh h bash > p.sh",
  ])("%p has no stdin record", async (command) => {
    const result = await enrich(command);
    expect(result.text).not.toContain('"stdin"');
    expect(result.audit[0]).not.toHaveProperty("stdinSource");
  });
});

/** The first call, with the source its record holds and the redirected ones
 *  listed after the records as one list. */
async function recordOf(command: string): Promise<{
  stdin: unknown;
  otherStdin: unknown;
  executesStdin: unknown;
  audit: SshEnrichmentResult["audit"][number] | undefined;
  text: string;
}> {
  const { text, audit } = await enrich(command);
  const entries = JSON.parse(text.slice("SSH_ANALYSIS\n".length));
  const [record] = entries;
  const [stdin, ...otherStdin] = [
    ...(record.stdin === undefined ? [] : [record.stdin]),
    ...entries.filter(
      ({ kind, call }: { kind: string; call?: number }) =>
        kind === "ssh-redirected-stdin" && call === 1,
    ),
  ];
  return {
    stdin,
    otherStdin: otherStdin.length === 0 ? undefined : otherStdin,
    executesStdin: record.signals.executesStdin,
    audit: audit[0],
    text,
  };
}

const UNNAMED = {
  status: "unresolved",
  reason: "the redirection into ssh does not name a file",
};
const NOT_READ = {
  status: "unresolved",
  reason:
    "input is redirected, but ssh may be an operand here, so the input was not read",
};
const PRODUCER = {
  status: "unresolved",
  reason: "pipeline producer is not one regular cat file",
};
const P = { status: "included", content: "echo from-p\n" };
const Q = { status: "included", content: "echo from-q\n" };

describe("several sources that may reach ssh's stdin", () => {
  test.each([
    ["cat p.sh | ssh h bash < sub/q.sh", P, [Q]],
    ["cat p.sh | ssh h bash < .env", P, [{ status: "blocked" }]],
    ["cat p.sh | ssh h bash < missing.sh", P, [{ status: "unavailable" }]],
    ["cat p.sh | ssh h bash < $X", P, [{ path: "$X", status: "unavailable" }]],
    ["cat p.sh | ssh h bash < <(gen)", P, [UNNAMED]],
    ["cat p.sh | ssh h bash <&3", P, [UNNAMED]],
    ["gen | ssh h bash < p.sh", PRODUCER, [P]],
    ["ssh h bash < p.sh < sub/q.sh", P, [Q]],
    ["ssh h bash < p.sh < <(gen) < sub/q.sh", P, [UNNAMED, Q]],
    ["cat p.sh | ssh h bash < sub/q.sh < p.sh", P, [Q, P]],
    ["cat p.sh | ssh h bash <&3 <&4 < <(gen)", P, [{ ...UNNAMED, times: 3 }]],
    [
      "ssh h bash < p.sh < sub/q.sh < p.sh",
      { ...P, times: 2 },
      [{ ...Q, status: "included" }],
    ],
  ])("%s: each is shown in order", async (command, stdin, otherStdin) => {
    const record = await recordOf(command);
    expect(record).toMatchObject({ stdin, otherStdin, executesStdin: true });
  });

  test.each([
    ["cat p.sh | ssh h bash < /dev/null", P, true],
    ["cat p.sh | ssh h bash <&0", P, true],
    ["cat p.sh | ssh h bash < /dev/stdin", P, true],
    ["cat p.sh | ssh h bash <<E\nls\nE", P, true],
    ["cat p.sh | ssh h bash <<< ls", P, true],
    ["cat p.sh | ssh -n h bash < sub/q.sh", P, false],
    ["ssh h bash < <(gen)", UNNAMED, true],
    ["ssh h bash< <(gen) > out", UNNAMED, true],
    ["< <(gen) ssh h bash", UNNAMED, true],
    ["ssh h 'cat > f' < <(gen)", UNNAMED, false],
    ["gen | ssh h bash < /dev/null", PRODUCER, true],
    ["ssh h bash <(gen)", undefined, false],
  ])("%s has one source", async (command, stdin, executesStdin) => {
    const record = await recordOf(command);
    expect(record.executesStdin).toBe(executesStdin);
    if (stdin === undefined) expect(record.stdin).toBeUndefined();
    else expect(record.stdin).toMatchObject(stdin);
    expect(record.otherStdin).toBeUndefined();
    expect(record.audit).not.toHaveProperty("otherStdin");
  });

  test("the audit names each file and the signals cover each content", async () => {
    await writeFile(join(directory, "sub", "url.sh"), "curl https://q.test\n");
    const { audit, text } = await recordOf(
      "cat p.sh | ssh h bash < sub/url.sh < missing.sh",
    );
    expect(audit).toMatchObject({
      stdinSource: join(directory, "p.sh"),
      stdinStatus: "included",
      otherStdin: [
        {
          stdinSource: join(directory, "sub/url.sh"),
          stdinStatus: "included",
        },
        {
          stdinSource: join(directory, "missing.sh"),
          stdinStatus: "unavailable",
          stdinReason: expect.stringMatching(/ENOENT|no such file/i),
        },
      ],
    });
    expect(text).toContain('"https://q.test"');
  });

  test("the audit holds the path of a file without a credential in it", async () => {
    const value = ["abcdef", "1234567890", "XYZ"].join("");
    const target = `$(curl -H 'Authorization: Bearer ${value}' u)`;
    const { text, audit } = await enrich(
      `cat 'token=${value}' | ssh h bash < "${target}" < 'token=${value}/x' < p.sh`,
    );
    expect(JSON.stringify([text, audit])).not.toContain(value);
    expect(audit[0]).toMatchObject({
      stdinSource: `${directory}/token=[REDACTED:credential]`,
      stdinReason: expect.stringMatching(/ENOENT|no such file/i),
      otherStdin: [
        { stdinSource: target.replace(value, "[REDACTED:bearer]") },
        { stdinSource: `${directory}/token=[REDACTED:credential]` },
        { stdinSource: join(directory, "p.sh"), stdinStatus: "included" },
      ],
    });
  });

  test.each(["", "< p.sh", "< $X", "< <(gen)", "<<< ls", "< /dev/null"])(
    "a missing piped file is denied as before with %p",
    async (redirection) => {
      const result = await enrich(`cat missing.sh | ssh h bash ${redirection}`);
      expect(result.preflightDenial).toContain(join(directory, "missing.sh"));
    },
  );
});

describe("input redirected where ssh is not known to be the command", () => {
  test.each([
    "flock l ssh h bash < p.sh",
    "caffeinate -i ssh h bash < p.sh",
    "script -q f ssh h bash < p.sh",
    "xargs ssh h bash < p.sh",
    "sshpass -p x grep ssh hosts < p.sh",
    "echo ssh h < p.sh < sub/q.sh",
    "echo $(a) ssh h < p.sh",
    "grep ssh hosts < p.sh",
  ])("%s has one mark and no file", async (command) => {
    const { stdin, otherStdin, audit, text } = await recordOf(command);
    expect(stdin).toMatchObject(NOT_READ);
    expect(otherStdin).toBeUndefined();
    expect(text).not.toContain("from-");
    expect(audit).not.toHaveProperty("stdinStatus");
  });

  test("the mark comes after the piped file", async () => {
    expect(
      await recordOf("cat p.sh | xargs ssh h bash < sub/q.sh"),
    ).toMatchObject({ stdin: P, otherStdin: [NOT_READ], executesStdin: false });
  });
});

describe("a line of a heredoc body that runs here", () => {
  test.each([
    "bash <<E | ssh h1 cat\nssh h2 bash < p.sh\nE",
    "cat <<E | sudo bash | ssh h1 cat\nssh h2 bash < p.sh\nE",
    "ssh h1 bash <<E\n$(ssh h2 bash < $PWD/p.sh)\nE",
  ])("%p reads the local file", async (command) => {
    const { audit } = await enrich(command.replace("$PWD", directory));
    expect(audit[1]).toMatchObject({
      destination: "h2",
      stdinSource: join(directory, "p.sh"),
      stdinStatus: "included",
    });
  });
});

describe("a heredoc for a command that only has a word named ssh", () => {
  test.each([
    "bash -s ssh",
    "bash -s ssh h",
    "python3 - ssh h",
    "bash deploy.sh ssh",
    "bash -c cat ssh",
    "GIT_SSH=/usr/bin/ssh bash",
    "sudo -u ssh bash",
    "sudo -u ssh -i",
    "su - ssh",
    "runuser -u ssh -- bash",
    "python3 run.py ssh",
    "python3.12 run.py ssh",
  ])("%s runs its body here", async (reader) => {
    const { audit } = await enrich(`${reader} <<E\nssh h2 bash < p.sh\nE`);
    expect(audit.at(-1)).toMatchObject({
      destination: "h2",
      stdinStatus: "included",
    });
  });

  test.each([
    "docker exec -i app bash",
    "docker exec -i ssh bash",
    "docker exec -i -- ssh bash",
  ])("%s runs its body in the container", async (reader) => {
    const { audit } = await enrich(`${reader} <<E\nssh h2 bash < p.sh\nE`);
    expect(audit.at(-1)).toMatchObject({
      stdinReason: "a here-document may hide the working directory",
    });
  });

  test.each([
    "cat > f <<E",
    "sudo tee f <<E",
    "for x in a; do cat <<E; done",
    "if grep -q ssh <<E; then ls; fi",
    "bash $(x) <<E",
    "(bash <<E) | ssh h bash",
    "ls | ssh h bash; cat > f <<E",
    "cat $(x) <<E | wc -l",
  ])("%s keeps its body here", async (reader) => {
    const { audit } = await enrich(
      `${reader}\nssh h2 bash < ${join(directory, "p.sh")}\nE`,
    );
    expect(audit.at(-1)).toMatchObject({
      destination: "h2",
      stdinStatus: "included",
    });
  });

  test("so does one that a pipeline without ssh reads", async () => {
    const { audit } = await enrich(
      "cat <<E | grep ssh | wc -l\nssh h2 bash < p.sh\nE",
    );
    expect(audit.at(-1)).toMatchObject({
      destination: "h2",
      stdinStatus: "included",
    });
  });
});

test("a relative path in a substitution of a heredoc is not looked up", async () => {
  const { audit } = await enrich("ssh h1 bash <<E\n$(ssh h2 bash < p.sh)\nE");
  expect(audit[1]).toMatchObject({
    destination: "h2",
    stdinSource: "p.sh",
    stdinStatus: "unavailable",
    stdinReason: "a here-document may hide the working directory",
  });
});

describe("a redirection in a heredoc body sent to the far side", () => {
  test.each([
    "ssh h bash <<E\nssh h2 bash < p.sh\nE",
    "ssh h bash <<'E'\nssh h2 bash < p.sh\nE\nls",
    "cat <<E | ssh h bash\nssh h2 bash < p.sh\nE",
    "(cat <<E) | ssh h bash\nssh h2 bash < p.sh\nE",
    "ssh h bash <<E\nssh h2 bash < p.sh",
    "ssh h bash <<'E'\n$(ssh h2 bash < p.sh)\nE",
    "sudo -u app ssh h bash <<E\nssh h2 bash < p.sh\nE",
    "sshpass -p x ssh h bash <<E\nssh h2 bash < p.sh\nE",
    "GIT_SSH=/usr/bin/ssh ssh h bash <<E\nssh h2 bash < p.sh\nE",
    "docker exec -i app ssh h bash <<E\nssh h2 bash < p.sh\nE",
    "bash -c 'ssh h bash' ssh <<E\nssh h2 bash < p.sh\nE",
    // A wrapper that is not known.
    "flock lock ssh h bash <<E\nssh h2 bash < p.sh\nE",
    "cat <<E | grep ssh | ssh h bash\nssh h2 bash < p.sh\nE",
    // A substitution before the heredoc.
    "ssh $(cat hosts) bash <<'E'\nssh h2 bash < p.sh\nE",
    "ssh -i $(pwd)/key h bash <<E\nssh h2 bash < p.sh\nE",
    "ssh $(a $(b) c) bash <<E\nssh h2 bash < p.sh\nE",
    "env X=$(y) ssh h bash <<E\nssh h2 bash < p.sh\nE",
    "docker exec $(id) ssh h bash <<E\nssh h2 bash < p.sh\nE",
    "$(which ssh) h bash <<E\nssh h2 bash < p.sh\nE",
    "cat <<E $(x) | ssh h bash\nssh h2 bash < p.sh\nE",
    "cat <<E | tr $(x) y | ssh h bash\nssh h2 bash < p.sh\nE",
    "cat <<E | env X=$(y) ssh h bash\nssh h2 bash < p.sh\nE",
    // A group or loop with the ssh or the heredoc in it.
    "{ ssh h bash; } <<E\nssh h2 bash < p.sh\nE",
    "(ssh h bash) <<E\nssh h2 bash < p.sh\nE",
    "while read l; do ssh h $l; done <<E\nssh h2 bash < p.sh\nE",
    "{ cat <<E; } | ssh h bash\nssh h2 bash < p.sh\nE",
    "(cat <<E; ls) | ssh h bash\nssh h2 bash < p.sh\nE",
    "for x in a; do cat <<E; done | ssh h bash\nssh h2 bash < p.sh\nE",
    "cat <<E | (cat) | ssh h bash\nssh h2 bash < p.sh\nE",
    "cat <<E | { cd x; ssh h bash; }\nssh h2 bash < p.sh\nE",
    "ssh h bash < <(cat <<E\nssh h2 bash < p.sh\nE\n)",
    "cat <<E > >(ssh h bash)\nssh h2 bash < p.sh\nE",
    // Programs that may start ssh or pass the text on to one.
    "autossh h bash <<E\nssh h2 bash < p.sh\nE",
    "$SSH h bash <<E\nssh h2 bash < p.sh\nE",
    "cat <<E | grep bash | ssh h bash\nssh h2 bash < p.sh\nE",
    "cat <<E | bash filter.sh | ssh h bash\nssh h2 bash < p.sh\nE",
    // A heredoc for ssh in one that a local shell runs.
    "bash <<A\nssh h bash <<B\nssh h2 bash < p.sh\nB\nA",
  ])("%p does not read the local file", expectNotRead);

  // Programs that may start the ssh among their arguments.
  test.each([
    "bash retry.sh ssh h bash",
    "bash ./retry.sh 3 ssh -T h 'bash -s'",
    "sudo bash retry.sh ssh h bash",
    "sh wait-for-it.sh db:5432 -- ssh h bash",
    "python3 retry.py ssh h bash",
    "python3.12 retry.py ssh h bash",
    "python3 -m retry ssh h bash",
    "node run.js ssh h bash",
    "perl -e 'alarm shift; exec @ARGV' 10 ssh h bash",
    "bash -c '\"$@\"; cat' _ ssh h bash",
    "docker exec -i app bash retry.sh ssh h bash",
    "./retry.sh ssh h bash",
    "find . -exec ssh h bash ';'",
    "bash -c 'ssh h bash; cat' ssh",
  ])("%s <<E does not read it either", (reader) =>
    expectNotRead(`${reader} <<E\nssh h2 bash < p.sh\nE`),
  );

  async function expectNotRead(command: string): Promise<void> {
    const { text, audit } = await enrich(command);
    expect(text).not.toContain("from-p");
    expect(audit.at(-1)).toMatchObject({
      destination: "h2",
      stdinSource: "p.sh",
      stdinStatus: "unavailable",
      stdinReason: "the redirected file is on the far side of another ssh",
    });
  }
});

test("a line of a heredoc is told from one with another substitution", async () => {
  const command =
    "ssh h bash <<'E'\nssh $(cat h2) bash < p.sh\nE\nssh $(cat h3)";
  const far = await enrich(`${command} uptime`);
  expect(far.audit[1]).toMatchObject({ stdinStatus: "unavailable" });
  expect(far.text).not.toContain("from-p");
  const here = await enrich(`${command} bash < ${join(directory, "p.sh")}`);
  expect(here.audit.map(({ stdinStatus }) => stdinStatus)).toEqual([
    undefined,
    "unavailable",
    "included",
  ]);
});

test("a line that stands in a heredoc and outside it is read", async () => {
  const line = `ssh $(cat h2) bash < ${join(directory, "p.sh")}`;
  const { audit } = await enrich(`ssh h bash <<'E'\n${line}\nE\n${line}`);
  expect(audit[2]).toMatchObject({ stdinStatus: "included" });
});

test("a redirection after many substitutions is read", async () => {
  expect(await recordOf(`ssh h ${"$(a) ".repeat(500)}< p.sh`)).toMatchObject({
    stdin: P,
  });
});

test("a redirection after a heredoc body is read", async () => {
  const { audit } = await enrich("ssh h <<E\nls\nE\nssh h bash < p.sh");
  expect(audit[1]).toMatchObject({ stdinStatus: "included" });
});

describe("the size budget the sources share", () => {
  const MAX = 6000;
  const run = (command: string): Promise<SshEnrichmentResult> =>
    enrichSshEvidence(
      request({ patterns: [command], metadata: { command } }),
      directory,
      directory,
      MAX,
    );

  beforeAll(async () => {
    await writeFile(join(directory, "big.sh"), 'echo "big"\n'.repeat(2000));
    await writeFile(join(directory, "wide.sh"), "\u00e9\u00e9\n".repeat(3000));
    const url = (at: number): string =>
      `https://u${at}.test/${"a".repeat(600)}\n`;
    const urls = Array.from({ length: 8 }, (_, at) => url(at)).join("");
    await writeFile(join(directory, "urls.sh"), urls);
  });

  test.each([
    "cat p.sh | ssh h bash < big.sh",
    "ssh h bash < big.sh; cat p.sh | ssh h2 bash",
    "ssh h bash < big.sh < big.sh; cat p.sh | ssh h2 bash",
    "ssh h bash < wide.sh; cat p.sh | ssh h2 bash",
    "ssh h bash < urls.sh; cat p.sh | ssh h2 bash",
  ])("%s keeps the piped file and stays inside it", async (command) => {
    const { text, audit } = await run(command);
    expect(text).toContain("from-p");
    expect(text).not.toContain("ssh_enrichment_truncated");
    expect(text.length).toBeLessThanOrEqual(MAX + "SSH_ANALYSIS\n".length);
    expect(JSON.stringify(audit)).toContain('"truncated"');
  });

  test("a redirected file after a piped one that fills it is counted", async () => {
    const { audit, text } = await run("cat big.sh | ssh h bash < p.sh");
    expect(text).toEndWith('\n<ssh_redirections_not_shown count="1" />');
    expect(audit[0]).toMatchObject({
      stdinStatus: "truncated",
      otherStdin: [
        {
          stdinStatus: "truncated",
          stdinReason: expect.stringMatching(/: 1$/),
        },
      ],
    });
  });

  test("a redirection that does not fit leaves the text of the piped files unchanged", async () => {
    const piped = "cat p.sh | ssh h bash -; cat big.sh | ssh h2 bash -";
    const plain = await run(piped);
    const redirected = await run(piped.replace("h bash -", "h bash - < x"));
    expect(redirected.text).toBe(
      `${plain.text}\n<ssh_redirections_not_shown count="1" />`,
    );
  });

  test("redirections past the room or the limit are counted, not listed", async () => {
    const paths = Array.from({ length: 300 }, (_, at) => ` </a${at}`).join("");
    const command = `cat p.sh | ssh z bash${paths}; cat sub/q.sh | ssh y bash < p.sh`;
    for (const max of [MAX, 1_000_000]) {
      const { text, audit } = await enrichSshEvidence(
        request({ patterns: [command], metadata: { command } }),
        directory,
        directory,
        max,
      );
      const { otherStdin = [], ...first } = audit[0] ?? {};
      expect(first).toMatchObject({ stdinStatus: "included" });
      expect(otherStdin.length).toBeLessThanOrEqual(65);
      const left = 301 - (otherStdin.length - 1);
      expect(otherStdin.at(-1)).toEqual({
        stdinStatus: "truncated",
        stdinReason: `redirections into ssh that the evidence does not show: ${left}`,
      });
      expect(text).toContain("from-p");
      expect(text).toContain("from-q");
      expect(text).toEndWith(`<ssh_redirections_not_shown count="${left}" />`);
      expect(audit[1]).not.toHaveProperty("otherStdin");
    }
  });

  test.each(["<p.sh", "</a", "< <(gen) ", "<$X"])(
    "80 times %p leaves the next piped file in the evidence",
    async (redirection) => {
      const { text, audit } = await run(
        `cat p.sh | ssh z bash${redirection.repeat(80)}; cat sub/q.sh | ssh y bash`,
      );
      expect(text).toContain("from-q");
      expect(text).toContain('"times": 80');
      expect(text).not.toContain("not_shown");
      expect(audit[1]).toMatchObject({ stdinStatus: "included" });
    },
  );

  test("a private key marker in a redirected file hides nothing after it", async () => {
    await writeFile(
      join(directory, "key"),
      `-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: 1\n${"aB3".repeat(20)}\n`,
    );
    const { text, audit } = await run(
      "ssh z bash < key; cat sub/q.sh | ssh y bash",
    );
    expect(text).toContain("from-q");
    expect(audit[0]).toMatchObject({ stdinStatus: "blocked" });
  });
});

describe("the work for a long command", () => {
  async function workFor(
    command: string,
  ): Promise<{ opened: number; listed: number; auditChars: number }> {
    const open = spyOn(fsPromises, "open");
    try {
      const { audit } = await enrich(command);
      return {
        opened: open.mock.calls.length,
        listed: audit.reduce(
          (sum, { stdinStatus, otherStdin = [] }) =>
            sum + (stdinStatus === undefined ? 0 : 1) + otherStdin.length,
          0,
        ),
        auditChars: JSON.stringify(audit).length,
      };
    } finally {
      open.mockRestore();
    }
  }
  const long = (unit: string): string =>
    unit.repeat(Math.floor(27_000 / unit.length));

  // The records of so many calls leave no room for a redirected file.
  test.each([
    "ssh $(a) <p.sh ",
    `ssh $(a)${"<p.sh".repeat(12)} `,
    "ssh h bash <p.sh;",
    "ssh h<nope;",
    "ssh $(a) ",
    "flock l ssh h bash <p.sh;",
    "cat <<E | ssh h\nssh j <p.sh\nE\n",
  ])("%p repeated opens no file and adds one audit entry", async (unit) => {
    const { opened, listed, auditChars } = await workFor(long(unit));
    expect(opened).toBe(0);
    const plain = await workFor(long(unit).replaceAll("<p.sh", " xxxx"));
    expect(listed).toBeLessThanOrEqual(plain.listed + 1);
    expect(auditChars).toBeLessThan(2 * plain.auditChars);
  });

  test.each([
    ["ssh h bash", "<p.sh "],
    ["ssh h bash", "<p.sh <./p.sh <sub/../p.sh "],
    ["ssh h bash", "$(a) <p.sh "],
    ["cat p.sh | ssh h bash", "<p.sh "],
  ])("%s with %p repeated opens the file once", async (call, unit) => {
    const { opened, listed } = await workFor(`${call} ${long(unit)}`);
    expect(opened).toBe(1);
    expect(listed).toBeLessThanOrEqual(4);
  });

  test("a piped file is opened once", async () => {
    expect((await workFor(long("cat p.sh | ssh h bash;"))).opened).toBe(1);
  });

  test("no file is opened after one that takes the room", async () => {
    await writeFile(join(directory, "huge"), "echo huge\n".repeat(20_000));
    const { opened, listed } = await workFor(
      "ssh h <huge;ssh h <p.sh;ssh h <sub/q.sh",
    );
    expect(opened).toBe(1);
    expect(listed).toBe(2);
  });
});
