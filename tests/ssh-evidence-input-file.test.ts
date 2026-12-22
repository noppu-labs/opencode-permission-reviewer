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

  test("a file piped in as well keeps its record and its denial", async () => {
    const piped = await enrich("cat p.sh | ssh h bash < sub/q.sh");
    expect(piped.audit[0]?.stdinSource).toBe(join(directory, "p.sh"));
    const missing = await enrich("cat missing.sh | ssh h bash < p.sh");
    expect(missing.preflightDenial).toContain(join(directory, "missing.sh"));
  });
});
