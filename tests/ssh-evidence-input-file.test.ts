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
    ["ssh h bash < missing.sh < p.sh", "p.sh", "echo from-p"],
    ["cd sub && ssh h bash < q.sh", "sub/q.sh", "echo from-q"],
    ["gen | ssh h bash < p.sh", "p.sh", "echo from-p"],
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
    "ssh h bash < p.sh <<< ls",
    "ssh h bash < /dev/null",
    "ssh h bash 3< p.sh",
    "ssh h bash > p.sh",
  ])("%p has no stdin record", async (command) => {
    const result = await enrich(command);
    expect(result.text).not.toContain('"stdin"');
    expect(result.audit[0]).not.toHaveProperty("stdinSource");
  });
});

/** The ssh record of `command` and its audit entry. */
async function recordOf(command: string): Promise<{
  stdin: unknown;
  executesStdin: unknown;
  source: string | undefined;
  text: string;
}> {
  const { text, audit } = await enrich(command);
  const [record] = JSON.parse(text.slice("SSH_ANALYSIS\n".length));
  return {
    stdin: record.stdin,
    executesStdin: record.signals.executesStdin,
    source: audit[0]?.stdinSource,
    text,
  };
}

const UNRESOLVED = {
  status: "unresolved",
  reason: "the redirection into ssh does not name a file",
};

describe("a redirection into ssh next to a pipe", () => {
  test.each([
    ["< sub/q.sh", "included", "sub/q.sh"],
    ["< .env", "blocked", ".env"],
    ["< missing.sh", "unavailable", "missing.sh"],
    ["<<< ls < sub/q.sh", "included", "sub/q.sh"],
  ])("%s: the file it names is shown", async (redirection, status, path) => {
    const record = await recordOf(`cat p.sh | ssh h bash ${redirection}`);
    expect(record.stdin).toMatchObject({ status });
    expect(record.source).toBe(join(directory, path));
    expect(record.executesStdin).toBe(true);
    expect(record.text).not.toContain("from-p");
  });

  test("an expanded path is unavailable", async () => {
    const record = await recordOf("cat p.sh | ssh h bash < $X");
    expect(record.stdin).toMatchObject({ path: "$X", status: "unavailable" });
    expect(record.executesStdin).toBe(true);
  });

  test.each([
    ["cat p.sh | ssh h bash < <(gen)", UNRESOLVED, true],
    ["ssh h bash < <(gen)", UNRESOLVED, true],
    ["ssh h bash< <(gen) > out", UNRESOLVED, true],
    ["ssh h bash < p.sh < <(gen)", UNRESOLVED, true],
    ["cat p.sh | ssh h bash <&3", UNRESOLVED, true],
    ["ssh h 'cat > f' < <(gen)", UNRESOLVED, false],
    ["cat p.sh | ssh h bash <<E\nls\nE", undefined, true],
    ["cat p.sh | ssh h bash <<< ls", undefined, true],
    ["cat p.sh | ssh h bash < /dev/null", undefined, false],
    ["cat p.sh | ssh h bash <&-", undefined, false],
    ["cat p.sh | ssh h python - < /dev/null", undefined, true],
    ["gen | ssh h python - < /dev/null", undefined, false],
    ["ssh h bash <(gen)", undefined, false],
  ])("%s", async (command, stdin, executesStdin) => {
    const record = await recordOf(command);
    expect(record).toMatchObject({ executesStdin });
    expect(record.stdin).toEqual(stdin);
    expect(record.source).toBeUndefined();
    expect(record.text).not.toContain("from-p");
  });

  test("a redirection of its own stdin leaves the pipe", async () => {
    const record = await recordOf("cat p.sh | ssh h bash <&0");
    expect(record.source).toBe(join(directory, "p.sh"));
    expect(record.executesStdin).toBe(true);
  });

  test.each(["", "< p.sh", "< $X", "< <(gen)", "<<< ls", "< /dev/null"])(
    "a missing piped file is denied as before with %p",
    async (redirection) => {
      const result = await enrich(`cat missing.sh | ssh h bash ${redirection}`);
      expect(result.preflightDenial).toContain(join(directory, "missing.sh"));
    },
  );
});
