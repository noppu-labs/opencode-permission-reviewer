import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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
    ["ssh -W db:22 h < p.sh", "p.sh", "echo from-p"],
    ["sshpass -p x ssh h bash < p.sh", "p.sh", "echo from-p"],
    ["bash <<E\nssh h bash < p.sh\nE", "p.sh", "echo from-p"],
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
    "echo ssh h < p.sh",
    "grep -c ssh hosts < p.sh",
    "sshpass -p x grep ssh hosts < p.sh",
    "xargs ssh h bash < p.sh",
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

async function recordOf(command: string): Promise<{
  stdin: unknown;
  otherStdin: unknown;
  executesStdin: unknown;
  audit: SshEnrichmentResult["audit"][number] | undefined;
  text: string;
}> {
  const { text, audit } = await enrich(command);
  const [record] = JSON.parse(text.slice("SSH_ANALYSIS\n".length));
  return {
    stdin: record.stdin,
    otherStdin: record.otherStdin,
    executesStdin: record.signals.executesStdin,
    audit: audit[0],
    text,
  };
}

const UNNAMED = {
  status: "unresolved",
  reason: "the redirection into ssh does not name a file",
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
    ["cat p.sh | xargs ssh h bash < sub/q.sh", P, false],
    ["ssh h bash < <(gen)", UNNAMED, true],
    ["ssh h bash< <(gen) > out", UNNAMED, true],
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

  test.each(["", "< p.sh", "< $X", "< <(gen)", "<<< ls", "< /dev/null"])(
    "a missing piped file is denied as before with %p",
    async (redirection) => {
      const result = await enrich(`cat missing.sh | ssh h bash ${redirection}`);
      expect(result.preflightDenial).toContain(join(directory, "missing.sh"));
    },
  );
});

describe("a redirection in a heredoc body sent to the far side", () => {
  test.each([
    "ssh h bash <<E\nssh h2 bash < p.sh\nE",
    "ssh h bash <<'E'\nssh h2 bash < p.sh\nE\nls",
    "cat <<E | ssh h bash\nssh h2 bash < p.sh\nE",
    "(cat <<E) | ssh h bash\nssh h2 bash < p.sh\nE",
    "ssh h bash <<E\nssh h2 bash < p.sh",
  ])("%p does not read the local file", async (command) => {
    const { text, audit } = await enrich(command);
    expect(text).not.toContain("from-p");
    expect(audit[1]).toMatchObject({
      destination: "h2",
      stdinSource: "p.sh",
      stdinStatus: "unavailable",
    });
  });
});

test("a redirection after more substitutions than are followed is marked", async () => {
  const call = (count: number): string =>
    `ssh h ${"$(a) ".repeat(count)}< p.sh`;
  expect(await recordOf(call(32))).toMatchObject({ stdin: P });
  expect(await recordOf(call(33))).toMatchObject({ stdin: UNNAMED });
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

  test("a redirected file after a piped one that fills it is still named", async () => {
    const { audit } = await run("cat big.sh | ssh h bash < p.sh");
    expect(audit[0]).toMatchObject({
      stdinStatus: "truncated",
      otherStdin: [
        { stdinSource: join(directory, "p.sh"), stdinStatus: "truncated" },
      ],
    });
  });
});
