import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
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
import { promisify } from "node:util";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import type { StartDirectory } from "../src/modules/analysis/walk/command-directories.ts";
import { startDirectoryFor } from "../src/modules/evidence/files/shell-workdir.ts";
import { enrichGitEvidence } from "../src/modules/evidence/git/git-evidence.ts";
import { enrichLocalScriptEvidence } from "../src/modules/evidence/local-script/local-script-evidence.ts";
import { enrichPackageScriptEvidence } from "../src/modules/evidence/package-script/package-script-evidence.ts";
import { enrichSshEvidence } from "../src/modules/evidence/ssh/ssh-evidence.ts";
import { collectVerifiedSshScript } from "../src/modules/evidence/ssh/verified-script-evidence.ts";
import { ScriptAnalysisRegistry } from "../src/modules/evidence/ssh/verified-ssh-script.ts";
import { request } from "./helpers.ts";

const execFileAsync = promisify(execFile);
const created: string[] = [];

interface Fixture {
  dir: string;
  outside: string;
}
let fx: Fixture;

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd });
}

async function repository(path: string, branch: string): Promise<void> {
  await mkdir(path, { recursive: true });
  await git(path, ["init", "-b", branch]);
  await git(path, ["config", "user.email", "reviewer@example.invalid"]);
  await git(path, ["config", "user.name", "Reviewer Test"]);
  await writeFile(join(path, "tracked.txt"), "x\n");
  await git(path, ["add", "tracked.txt"]);
  await git(path, ["commit", "-m", "fixture"]);
}

beforeEach(async () => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "reviewer-workdir-evidence-")),
  );
  const outside = await realpath(
    await mkdtemp(join(tmpdir(), "reviewer-workdir-outside-")),
  );
  created.push(dir, outside);
  await mkdir(join(dir, "sub"));
  await writeFile(join(dir, "z.sh"), "echo ROOT_SENTINEL\n");
  await writeFile(join(dir, "p.py"), "print('ROOT_P')\n");
  await writeFile(join(dir, "sub", "z.sh"), "echo SUB_SENTINEL\n");
  await writeFile(join(dir, "sub", "q.py"), "print('SUB_Q')\n");
  await writeFile(join(outside, "z.sh"), "echo OUT_SENTINEL\n");
  await writeFile(join(outside, "q.py"), "print('OUT_Q')\n");
  await writeFile(join(dir, "f"), "a file\n");
  await symlink(outside, join(dir, "out"));
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ scripts: { t: "echo ROOT" } }),
  );
  await repository(dir, "root-branch");
  await repository(join(dir, "sub"), "sub-branch");
  fx = { dir, outside };
});

afterEach(async () => {
  await Promise.all(
    created.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

function req(command: string, workdir?: unknown): PermissionRequest {
  return request({
    patterns: [command],
    metadata: {
      command,
      ...(workdir === undefined ? {} : { toolInput: { command, workdir } }),
    },
  });
}

// Every row is built through startDirectoryFor, as the assembler does.
const UNUSABLE: Array<[string, unknown]> = [
  ["a file", "f"],
  ["a missing path", "nope"],
  ["a NUL", "a\0b"],
];

async function startFor(workdir: unknown): Promise<StartDirectory> {
  return startDirectoryFor(req("x", workdir), fx.dir);
}

describe("local script", () => {
  test("a script resolves in the stated workdir", async () => {
    const start = await startFor("sub");
    const { text } = await enrichLocalScriptEvidence(
      req("bash z.sh", "sub"),
      fx.dir,
      fx.dir,
      8000,
      fx.dir,
      start,
    );
    expect(text).toContain("SUB_SENTINEL");
    expect(text).not.toContain("ROOT_SENTINEL");
  });

  test("a workdir outside the approved roots stays blocked", async () => {
    const start = await startFor("out");
    expect(start.directory).toBe(fx.outside);
    const { text } = await enrichLocalScriptEvidence(
      req("bash z.sh", "out"),
      fx.dir,
      fx.dir,
      8000,
      fx.dir,
      start,
    );
    expect(text).toContain("blocked");
    expect(text).not.toContain("OUT_SENTINEL");
    expect(text).not.toContain("ROOT_SENTINEL");
  });

  test.each(UNUSABLE)(
    "%s as workdir gives unavailable evidence",
    async (_n, workdir) => {
      const start = await startFor(workdir);
      expect(start.directory).toBeUndefined();
      const { text } = await enrichLocalScriptEvidence(
        req("bash z.sh", workdir),
        fx.dir,
        fx.dir,
        8000,
        fx.dir,
        start,
      );
      expect(text).toContain("unavailable");
      expect(text).not.toContain("ROOT_SENTINEL");
    },
  );
});

describe("ssh", () => {
  test("a piped file resolves in the stated workdir", async () => {
    const command = "cat q.py | ssh host python3";
    const start = await startFor("sub");
    const stated = await enrichSshEvidence(
      req(command, "sub"),
      fx.dir,
      fx.dir,
      8000,
      start,
    );
    expect(stated.preflightDenial).toBeUndefined();
    expect(stated.text).toContain("SUB_Q");
    const unstated = await enrichSshEvidence(
      req(command),
      fx.dir,
      fx.dir,
      8000,
    );
    expect(unstated.preflightDenial).toBeDefined();
  });

  test("a workdir outside the approved roots stays blocked", async () => {
    const start = await startFor("out");
    const result = await enrichSshEvidence(
      req("cat q.py | ssh host python3", "out"),
      fx.dir,
      fx.dir,
      8000,
      start,
    );
    expect(result.text).not.toContain("OUT_Q");
    expect(result.audit[0]?.stdinStatus).toBe("blocked");
  });

  test.each(UNUSABLE)(
    "%s as workdir never reads the session directory's file",
    async (_n, workdir) => {
      const start = await startFor(workdir);
      const result = await enrichSshEvidence(
        req("cat p.py | ssh host python3", workdir),
        fx.dir,
        fx.dir,
        8000,
        start,
      );
      expect(result.preflightDenial).toBeUndefined();
      expect(result.text).not.toContain("ROOT_P");
      expect(result.audit[0]?.stdinStatus).toBe("unavailable");
    },
  );
});

describe("git", () => {
  test("git state is read from the stated workdir", async () => {
    const start = await startFor("sub");
    const { text } = await enrichGitEvidence(
      req("git commit -m x", "sub"),
      fx.dir,
      8000,
      fx.dir,
      start,
    );
    expect(text).toContain("sub-branch");
    expect(text).not.toContain("root-branch");
  });

  test("a workdir outside the approved roots stays unavailable", async () => {
    const start = await startFor("out");
    const { text } = await enrichGitEvidence(
      req("git commit -m x", "out"),
      fx.dir,
      8000,
      fx.dir,
      start,
    );
    expect(text).toContain("unavailable");
    expect(text).not.toContain("root-branch");
  });

  test.each(UNUSABLE)(
    "%s as workdir never reads the session repository",
    async (_n, workdir) => {
      const start = await startFor(workdir);
      const { text } = await enrichGitEvidence(
        req("git commit -m x", workdir),
        fx.dir,
        8000,
        fx.dir,
        start,
      );
      expect(text).toContain("unavailable");
      expect(text).not.toContain("root-branch");
    },
  );
});

describe("package script", () => {
  test.each(UNUSABLE)(
    "%s as workdir never shows the root manifest",
    async (_n, workdir) => {
      const start = await startFor(workdir);
      const { text } = await enrichPackageScriptEvidence(
        req("npm run t", workdir),
        fx.dir,
        fx.dir,
        8000,
        start,
      );
      expect(text).toContain("unresolved");
      expect(text).not.toContain("echo ROOT");
    },
  );

  test("the stated workdir selects the manifest", async () => {
    await writeFile(
      join(fx.dir, "sub", "package.json"),
      JSON.stringify({ scripts: { t: "echo SUBPKG" } }),
    );
    const start = await startFor("sub");
    const { text } = await enrichPackageScriptEvidence(
      req("npm run t", "sub"),
      fx.dir,
      fx.dir,
      8000,
      start,
    );
    expect(text).toContain("echo SUBPKG");
    expect(text).not.toContain("echo ROOT");
  });
});

describe("verified ssh script", () => {
  function verified(
    content: string,
  ): Parameters<typeof collectVerifiedSshScript>[0] {
    return {
      path: "z.sh",
      destination: "deploy@host.invalid",
      sha256: createHash("sha256").update(content).digest("hex"),
      shell: "bash",
    };
  }
  const collect = (
    command: ReturnType<typeof verified>,
    start: StartDirectory,
  ): ReturnType<typeof collectVerifiedSshScript> =>
    collectVerifiedSshScript(
      command,
      fx.dir,
      fx.dir,
      "s",
      "h",
      new ScriptAnalysisRegistry(),
      start,
    );

  test("a verified ssh script is read from the stated workdir", async () => {
    const start = await startFor("sub");
    const result = await collect(verified("echo SUB_SENTINEL\n"), start);
    expect(result.status).toBe("full");
    expect(result.text).toContain("SUB_SENTINEL");
    const root = await collect(verified("echo ROOT_SENTINEL\n"), start);
    expect(root.status).toBe("unavailable");
  });

  test.each(UNUSABLE)(
    "%s as workdir leaves the verified script unavailable",
    async (_n, workdir) => {
      const start = await startFor(workdir);
      const result = await collect(verified("echo ROOT_SENTINEL\n"), start);
      expect(result.status).toBe("unavailable");
      expect(result.text).not.toContain("ROOT_SENTINEL");
    },
  );

  test("a workdir outside the approved roots stays blocked", async () => {
    const start = await startFor("out");
    const result = await collect(verified("echo OUT_SENTINEL\n"), start);
    expect(result.status).toBe("unavailable");
    expect(result.text).not.toContain("OUT_SENTINEL");
  });
});
