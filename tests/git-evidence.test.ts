import { afterEach, describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import {
  chmod,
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
import {
  enrichGitEvidence,
  type GitEnrichmentResult,
} from "../src/modules/evidence/git/git-evidence.ts";
import {
  evidenceWith,
  KEY_BEGIN,
  KEY_BODY,
  KEY_END,
  QUOTED_SECRET,
} from "./evidence-redaction-fixtures.ts";
import { isolateGlobalGitConfig } from "./git-remote-fixtures.ts";
import { request } from "./helpers.ts";

isolateGlobalGitConfig();

const execFileAsync = promisify(execFile);
const temporaryDirectories: string[] = [];
const GIT_IDENTITY = [
  "-c",
  "user.name=Reviewer Test",
  "-c",
  "user.email=reviewer@example.invalid",
  "-c",
  "commit.gpgsign=false",
];

async function git(
  directory: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd: directory,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      ...env,
    },
  });
  return stdout;
}

async function repositoryAt(directory: string): Promise<string> {
  temporaryDirectories.push(directory);
  await mkdir(directory, { recursive: true });
  await git(directory, ["init", "-b", "staging"]);
  await writeFile(join(directory, "target.py"), "before = 1\n");
  await writeFile(join(directory, "unrelated.py"), "before = 1\n");
  await git(directory, ["add", "target.py", "unrelated.py"]);
  await git(directory, [...GIT_IDENTITY, "commit", "-m", "fixture"]);
  return directory;
}

async function repository(): Promise<string> {
  return repositoryAt(
    await realpath(await mkdtemp(join(tmpdir(), "approval-reviewer-git-"))),
  );
}

async function enrich(
  directory: string,
  command: string,
  maxChars: number,
  worktree?: string,
): Promise<GitEnrichmentResult> {
  return enrichGitEvidence(
    request({ patterns: [command], metadata: { command } }),
    directory,
    maxChars,
    worktree,
  );
}

async function addRemote(
  directory: string,
  name: string,
  url: string,
): Promise<void> {
  await git(directory, ["remote", "add", name, url]);
}

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    // Sequential: fixtures nest, so two recursive removals must not walk the same tree.
    await rm(directory, { recursive: true, force: true });
  }
});

describe("Git state evidence enrichment", () => {
  test("remote Git commands and command mentions never resolve against the local repository", async () => {
    const directory = await repository();
    await addRemote(
      directory,
      "origin",
      "https://local.example.invalid/project.git",
    );
    for (const command of [
      "printf git push origin",
      "ssh fixture.invalid git push origin",
      "sudo ssh fixture.invalid git push origin",
      "chroot ./root git push origin",
      "env -C other git push origin",
    ]) {
      // Sequential: each case spawns several git inspections under runGit's 2,000 ms timeout, so overlapping cases under CI load could time out into a false "unavailable".
      const result = await enrich(directory, command, 8000);
      expect(result.text).toBe("");
    }
    for (const command of [
      "env -u git git push origin",
      "sudo -u fixture git push origin",
      "git >output.log push origin",
    ]) {
      // Sequential: each case spawns several git inspections under runGit's 2,000 ms timeout, so overlapping cases under CI load could time out into a false "unavailable".
      const result = await enrich(directory, command, 8000);
      expect(result.text).toContain(
        "https://local.example.invalid/project.git",
      );
    }
  });

  test("quoted operator characters remain part of a literal remote operand", async () => {
    const directory = await repository();
    const url = "https://literal.example.invalid/a>b.git";
    const command = `git push '${url}' main`;
    const result = await enrich(directory, command, 8000);
    expect(result.text).toContain(url);
  });

  test("withholds successful but incomplete Git status output", async () => {
    const directory = await mkdtemp(join(tmpdir(), "reviewer-git-output-"));
    temporaryDirectories.push(directory);
    const bin = join(directory, "bin");
    await mkdir(bin);
    const executable = join(bin, "git");
    await writeFile(
      executable,
      `#!/usr/bin/env bun
const args = process.argv.slice(2)
if (args.includes("--get-regexp")) process.exit(1)
if (args.includes("--show-toplevel")) console.log(process.cwd())
else if (args.includes("status")) process.stdout.write(process.env.REVIEWER_SYNTHETIC_GIT_STATUS ?? "")
else process.exit(1)
`,
    );
    await chmod(executable, 0o755);
    const entry = new URL(
      "../src/modules/evidence/git/git-evidence.ts",
      import.meta.url,
    ).href;
    const command = "git checkout HEAD -- target.txt";
    const input = request({ patterns: [command], metadata: { command } });
    for (const stdout of ["", " M target.txt\n"]) {
      // Isolate the fake executable's PATH to this child so concurrent
      // evidence reads elsewhere keep using the real Git binary.
      const child = Bun.spawn({
        cmd: [
          process.execPath,
          "-e",
          `import { enrichGitEvidence } from ${JSON.stringify(entry)};
console.log((await enrichGitEvidence(${JSON.stringify(input)}, process.cwd(), 8000)).text)`,
        ],
        cwd: directory,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          REVIEWER_SYNTHETIC_GIT_STATUS: stdout,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      // Sequential: each case spawns a bun process, so running them one at a time keeps start-up load flat under CI.
      const [exitCode, text] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
      ]);
      expect(exitCode).toBe(0);
      const record = JSON.parse(text.replace(/^GIT_STATE_ANALYSIS\n/, ""));
      expect(record.status).toBe("unavailable");
      expect(record.reason).toContain("missing branch header");
      expect(record.planned.discardTargets).toEqual(["target.txt"]);
      expect(record.branch).toBeUndefined();
    }
  }, 30_000);

  test("separates preexisting staging from files a compound command plans to add", async () => {
    const directory = await repository();
    await writeFile(join(directory, "unrelated.py"), "before = 2\n");
    await git(directory, ["add", "unrelated.py"]);
    await writeFile(join(directory, "target.py"), "before = 3\n");
    const command = 'git add target.py && git commit -m "bounded change"';
    const result = await enrich(directory, command, 24_000);
    expect(result.text).toContain("GIT_STATE_ANALYSIS");
    expect(result.text).toContain('"branch": "staging"');
    expect(result.text).toContain('"commitRequested": true');
    expect(result.text).toContain('"plannedAdd"');
    expect(result.text).toContain("target.py");
    expect(result.text).toContain('"preexistingStaged"');
    expect(result.text).toContain("unrelated.py");
  });

  test("shows the bounded diff that checkout would discard", async () => {
    const directory = await repository();
    await writeFile(join(directory, "target.py"), "before = 99\n");
    const command = "git checkout HEAD -- target.py";
    const result = await enrich(directory, command, 24_000);
    expect(result.text).toContain('"discardTargets"');
    expect(result.text).toContain("target.py");
    expect(result.text).toContain(
      '"affectedTargetNumstat": "1\\t1\\ttarget.py',
    );
  });

  async function partialClone(
    firstFile: string,
    secondCommit: (source: string) => Promise<void>,
  ): Promise<{ clone: string; missing: () => Promise<string[]> }> {
    const root = await mkdtemp(
      join(tmpdir(), "approval-reviewer-git-partial-"),
    );
    temporaryDirectories.push(root);
    const source = join(root, "source");
    const clone = join(root, "clone");
    await mkdir(source, { recursive: true });
    await git(source, ["init", "-b", "main"]);
    await writeFile(join(source, firstFile), "one\n");
    await git(source, ["add", firstFile]);
    await git(source, [...GIT_IDENTITY, "commit", "-m", "one"]);
    await secondCommit(source);
    await git(source, ["config", "uploadpack.allowFilter", "true"]);
    await git(root, [
      "clone",
      "--no-local",
      "--filter=blob:none",
      `file://${source}`,
      clone,
    ]);
    const missing = async (): Promise<string[]> =>
      (await git(clone, ["rev-list", "--objects", "--all", "--missing=print"]))
        .split("\n")
        .filter((line) => line.startsWith("?"));
    return { clone, missing };
  }

  test("keeps Git queries local in a partial clone", async () => {
    const { clone, missing } = await partialClone("old.txt", async (source) => {
      await git(source, ["mv", "old.txt", "new.txt"]);
      await writeFile(join(source, "new.txt"), "two\n");
      await git(source, ["add", "new.txt"]);
      await git(source, [...GIT_IDENTITY, "commit", "-m", "two"]);
    });
    await git(clone, ["reset", "--soft", "HEAD~1"]);
    const before = await missing();
    expect(before.length).toBeGreaterThan(0);
    const result = await enrich(clone, "git restore -- new.txt", 24_000);
    const snapshot = JSON.parse(
      result.text.replace(/^GIT_STATE_ANALYSIS\n/, ""),
    ) as { status?: string; reason?: string };
    expect(snapshot.status).toBe("unavailable");
    expect(snapshot.reason).toContain("could not fetch");
    expect(await missing()).toEqual(before);
  }, 30_000);

  test("keeps Git queries local when only the target diff needs a missing object", async () => {
    const { clone, missing } = await partialClone("a.txt", async (source) => {
      await writeFile(join(source, "a.txt"), "two\n");
      await git(source, ["add", "a.txt"]);
      await git(source, [...GIT_IDENTITY, "commit", "-m", "two"]);
    });
    const fixtureEnv = { GIT_NO_LAZY_FETCH: "1" };
    await git(clone, ["update-ref", "HEAD", "HEAD~1"], fixtureEnv);
    await git(clone, ["read-tree", "HEAD"], fixtureEnv);
    const before = await missing();
    expect(before.length).toBeGreaterThan(0);
    const result = await enrich(clone, "git restore -- a.txt", 24_000);
    const snapshot = JSON.parse(
      result.text.replace(/^GIT_STATE_ANALYSIS\n/, ""),
    ) as {
      status?: string;
      branch?: string;
      affectedTargetNumstat?: string;
    };
    expect(snapshot.status).toBe("available");
    expect(snapshot.branch).toBe("main");
    expect(snapshot.affectedTargetNumstat).toStartWith("<unavailable:");
    expect(await missing()).toEqual(before);
  }, 30_000);

  test("uses the repository selected by cd or git -C inside the approved roots", async () => {
    const outer = await realpath(
      await mkdtemp(join(tmpdir(), "approval-reviewer-git-outer-")),
    );
    temporaryDirectories.push(outer);
    const directory = await repositoryAt(join(outer, "workspace", "repo"));
    await writeFile(join(directory, "target.py"), "selected = true\n");

    for (const command of [
      `cd ${directory} && git checkout HEAD -- target.py`,
      `git -C ${directory} checkout HEAD -- target.py`,
    ]) {
      // Sequential: each case spawns several git inspections under runGit's 2,000 ms timeout, so overlapping cases under CI load could time out into a false "unavailable".
      const result = await enrich(outer, command, 24_000);
      expect(result.text).toContain(`"repositoryRoot": "${directory}"`);
      expect(result.text).toContain('"branch": "staging"');
      expect(result.text).toContain(
        '"affectedTargetNumstat": "1\\t1\\ttarget.py',
      );
    }
  });

  test("blocks git inspection of a repository outside the approved roots", async () => {
    const workspace = await mkdtemp(
      join(tmpdir(), "approval-reviewer-git-ws-"),
    );
    temporaryDirectories.push(workspace);
    const elsewhere = await repository();
    await writeFile(join(elsewhere, "target.py"), "escape = true\n");

    for (const command of [
      `cd ${elsewhere} && git checkout HEAD -- target.py`,
      `git -C ${elsewhere} checkout HEAD -- target.py`,
    ]) {
      // Sequential: each case spawns several git inspections under runGit's 2,000 ms timeout, so overlapping cases under CI load could time out into a false "unavailable".
      const result = await enrich(workspace, command, 8_000);
      expect(result.text).toContain('"status": "unavailable"');
      expect(result.text).toContain(
        "planned Git directory is outside approved enrichment roots",
      );
      expect(result.text).not.toContain(`"repositoryRoot": "${elsewhere}"`);
      expect(result.text).not.toContain('"branch": "staging"');
    }
  });

  test("blocks a symlinked planned Git directory that resolves outside the roots", async () => {
    const workspace = await mkdtemp(
      join(tmpdir(), "approval-reviewer-git-link-"),
    );
    temporaryDirectories.push(workspace);
    const elsewhere = await repository();
    const link = join(workspace, "linked-repo");
    await symlink(elsewhere, link);

    const command = "git -C linked-repo checkout HEAD -- target.py";
    const result = await enrich(workspace, command, 8_000);
    expect(result.text).toContain('"status": "unavailable"');
    expect(result.text).toContain(
      "planned Git directory is outside approved enrichment roots",
    );
  });

  test("blocks a session directory inside a repository whose root is outside the roots", async () => {
    const outer = await repositoryAt(
      await mkdtemp(join(tmpdir(), "approval-reviewer-git-anc-")),
    );
    const sessionDirectory = join(outer, "workspace");
    await mkdir(sessionDirectory);
    await writeFile(join(outer, "target.py"), "ancestor = true\n");

    const command = "git checkout HEAD -- target.py";
    const result = await enrich(sessionDirectory, command, 8_000);
    expect(result.text).toContain('"status": "unavailable"');
    expect(result.text).toContain(
      "repository root is outside approved enrichment roots",
    );
    expect(result.text).not.toContain('"branch": "staging"');
  });

  test("allows the repository selected through a parent worktree", async () => {
    const outer = await repositoryAt(
      await realpath(
        await mkdtemp(join(tmpdir(), "approval-reviewer-git-parent-")),
      ),
    );
    const sessionDirectory = join(outer, "workspace");
    await mkdir(sessionDirectory);
    await writeFile(join(outer, "target.py"), "parent = true\n");

    const command = "git -C .. checkout HEAD -- target.py";
    const result = await enrich(sessionDirectory, command, 24_000, outer);
    expect(result.text).toContain(`"repositoryRoot": "${outer}"`);
    expect(result.text).toContain('"branch": "staging"');
  });

  test("marks shell-expanded planned paths as unresolved", async () => {
    const directory = await repository();
    const command =
      'git add "locales/$locale/messages.json" && git commit -m i18n';
    const result = await enrich(directory, command, 24_000);
    expect(result.text).toContain('"unresolvedPlannedPaths"');
    expect(result.text).toContain("$locale");
  });

  test("fails closed as unavailable outside a repository", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "approval-reviewer-no-git-"),
    );
    temporaryDirectories.push(directory);
    const command = "git commit -m test";
    const result = await enrich(directory, command, 8_000);
    expect(result.text).toContain('"status": "unavailable"');
    expect(result.text).toContain("not a git repository");
  });

  test("resolves the remote operand of a push to its configured URLs", async () => {
    const directory = await repository();
    const upstream = "https://example.invalid/upstream.git";
    await addRemote(directory, "origin", upstream);
    const command = "git push origin staging";
    const result = await enrich(directory, command, 24_000);
    expect(result.text).toContain('"input": "origin"');
    expect(result.text).toContain('"kind": "configured-remote"');
    expect(result.text).toContain('"pushUrls": [');
    expect(result.text).toContain(`"${upstream}"`);
    expect(result.text).toContain(`"fetchUrl": "${upstream}"`);
    expect(result.text).toContain('"configuredRemotes"');
  }, 30_000);

  test("reports every pushurl a push would contact", async () => {
    const directory = await repository();
    await addRemote(directory, "origin", "https://example.invalid/one.git");
    await git(directory, [
      "remote",
      "set-url",
      "--add",
      "--push",
      "origin",
      "https://example.invalid/two.git",
    ]);
    await git(directory, [
      "remote",
      "set-url",
      "--add",
      "--push",
      "origin",
      "https://example.invalid/three.git",
    ]);
    const command = "git push origin staging";
    const result = await enrich(directory, command, 24_000);
    expect(result.text).toContain("https://example.invalid/two.git");
    expect(result.text).toContain("https://example.invalid/three.git");
  }, 30_000);

  test("options with separate values do not mask the remote operand", async () => {
    const directory = await repository();
    const upstream = "https://example.invalid/upstream.git";
    await addRemote(directory, "origin", upstream);
    for (const command of [
      "git fetch --depth 1 origin",
      "git push -o ci.skip origin main",
      "git pull -s recursive origin main",
      "git ls-remote --sort=committerdate origin",
    ]) {
      // Sequential: each case spawns several git inspections under runGit's 2,000 ms timeout, so overlapping cases under CI load could time out into a false "unavailable".
      const result = await enrich(directory, command, 24_000);
      expect(result.text).toContain('"input": "origin"');
      expect(result.text).toContain('"kind": "configured-remote"');
    }
  }, 30_000);

  test("records each destination", async () => {
    const directory = await repository();
    await addRemote(
      directory,
      "origin",
      "https://example.invalid/upstream.git",
    );
    const both = await enrich(
      directory,
      "git push --repo https://override.example.invalid/x.git origin main",
      24_000,
    );
    expect(both.text).toContain(
      '"input": "https://override.example.invalid/x.git"',
    );
    expect(both.text).toContain('"input": "origin"');
    expect(both.text).toContain('"kind": "configured-remote"');
    for (const command of [
      "git push --repo=https://override.example.invalid/x.git main",
      "git push main --repo=https://override.example.invalid/x.git",
    ]) {
      // Sequential: each case spawns several git inspections under runGit's 2,000 ms timeout, so overlapping cases under CI load could time out into a false "unavailable".
      const result = await enrich(directory, command, 24_000);
      expect(result.text).toContain(
        '"input": "https://override.example.invalid/x.git"',
      );
      expect(result.text).toContain('"kind": "literal"');
      expect(result.text).not.toContain('"kind": "configured-remote"');
    }
  }, 30_000);

  test("redacts credential userinfo embedded in literal remote URLs", async () => {
    const directory = await repository();
    const secret = "syn" + "thetic-cred";
    const command = `git push https://user:${secret}@example.invalid/x.git main`;
    const result = await enrich(directory, command, 24_000);
    expect(result.text).toContain('"kind": "literal"');
    expect(result.text).toContain(
      '"url": "https://[REDACTED:userinfo]@example.invalid/x.git"',
    );
    expect(result.text).not.toContain(secret);
  }, 30_000);

  test("redacts long URL passwords before applying evidence bounds", async () => {
    const directory = await repository();
    const password = "synthetic-password-".repeat(40);
    const url = `https://user:${password}@example.invalid/x.git`;
    await addRemote(directory, "origin", url);
    await git(directory, ["config", "branch.staging.remote", url]);
    for (const command of [
      `git push ${url} main`,
      "git push origin main",
      "git pull",
    ]) {
      // Sequential: each case spawns several git inspections under runGit's 2,000 ms timeout, so overlapping cases under CI load could time out into a false "unavailable".
      const result = await enrich(directory, command, 24_000);
      expect(result.text).toContain(
        "https://[REDACTED:userinfo]@example.invalid/x.git",
      );
      expect(result.text).not.toContain("synthetic-password-");
    }
    for (const command of [
      `cd sub; git push ${url} main`,
      `git -C missing push ${url} main`,
      `git -C /outside push ${url} main`,
    ]) {
      // Sequential: each case spawns several git inspections under runGit's 2,000 ms timeout, so overlapping cases under CI load could time out into a false "unavailable".
      const result = await enrich(directory, command, 24_000);
      expect(result.text).toContain('"status": "unavailable"');
      expect(result.text).toContain(
        "https://[REDACTED:userinfo]@example.invalid/x.git",
      );
      expect(result.text).not.toContain("synthetic-password-");
    }
  }, 30_000);

  test("redacts a credential carried only in URL username", async () => {
    const directory = await repository();
    const credential = "synthetic-private-value-123456";
    const command = `git push https://${credential}@example.invalid/x.git main`;
    const result = await enrich(directory, command, 24_000);
    expect(result.text).toContain(
      "https://[REDACTED:userinfo]@example.invalid/x.git",
    );
    expect(result.text).not.toContain(credential);
  }, 30_000);

  test("reports an operand that matches no configured remote", async () => {
    const directory = await repository();
    const command = "git push HEAD:main";
    const result = await enrich(directory, command, 24_000);
    expect(result.text).toContain('"input": "HEAD:main"');
    expect(result.text).toContain('"kind": "unmatched"');
    expect(result.text).toContain("matches no configured remote");
  }, 30_000);

  test("resolves the default remote for an operand-less push", async () => {
    const directory = await repository();
    const upstream = "https://example.invalid/upstream.git";
    await addRemote(directory, "origin", upstream);
    const plain = await enrich(directory, "git push", 24_000);
    expect(plain.text).toContain('"source": "origin fallback"');
    expect(plain.text).toContain(`"${upstream}"`);

    const mirror = "https://mirror.example.invalid/rea.git";
    await addRemote(directory, "mirror", mirror);
    await git(directory, ["config", "remote.pushDefault", "mirror"]);
    const viaPushDefault = await enrich(directory, "git push", 24_000);
    expect(viaPushDefault.text).toContain('"source": "remote.pushDefault"');
    expect(viaPushDefault.text).toContain(`"${mirror}"`);

    // branch.*.remote may hold a URL instead of a remote name: reported as
    // the destination itself, not resolved as a name.
    await git(directory, [
      "config",
      "branch.staging.remote",
      "https://direct.example.invalid/u.git",
    ]);
    const viaBranchUrl = await enrich(directory, "git pull", 24_000);
    expect(viaBranchUrl.text).toContain('"source": "branch remote"');
    expect(viaBranchUrl.text).toContain("https://direct.example.invalid/u.git");
    expect(viaBranchUrl.text).toContain(
      "configured value is not a named remote",
    );
  }, 30_000);

  test("fetch --all, pull --all and remote update report every configured remote", async () => {
    const directory = await repository();
    await addRemote(directory, "origin", "https://example.invalid/up.git");
    for (const command of [
      "git fetch --all",
      "git pull --all",
      "git remote update",
    ]) {
      // Sequential: each case spawns several git inspections under runGit's 2,000 ms timeout, so overlapping cases under CI load could time out into a false "unavailable".
      const result = await enrich(directory, command, 24_000);
      expect(result.text).toContain('"source": "all configured remotes"');
      expect(result.text).toContain("origin");
    }
  }, 30_000);

  test("operands beyond the resolution cap are counted as omitted", async () => {
    const directory = await repository();
    for (const name of ["a", "b", "c", "d", "e", "f", "g"]) {
      // Sequential: each remote add rewrites the shared .git/config, which git locks while writing.
      await addRemote(directory, name, `https://example.invalid/${name}.git`);
    }
    // One remote operand per network command: push's extra positionals are
    // refspecs, not repositories.
    const command =
      "git fetch a && git fetch b && git fetch c && git fetch d && git fetch e && git fetch f && git fetch g";
    const result = await enrich(directory, command, 24_000);
    expect(result.text).toContain('"remoteTargetsOmitted": 2');
  }, 30_000);

  test("remote set-url surfaces the rewritten destination", async () => {
    const directory = await repository();
    await addRemote(directory, "origin", "https://old.example.invalid/u.git");
    const command =
      "git remote set-url origin https://new.example.invalid/u.git";
    const result = await enrich(directory, command, 24_000);
    expect(result.text).toContain('"input": "origin"');
    expect(result.text).toContain(
      '"input": "https://new.example.invalid/u.git"',
    );
    expect(result.text).toContain('"kind": "literal"');
  }, 30_000);

  test("commands without network subcommands carry no remote evidence", async () => {
    const directory = await repository();
    const command = 'git add target.py && git commit -m "local only"';
    const result = await enrich(directory, command, 24_000);
    expect(result.text).not.toContain("remoteTargets");
    expect(result.text).not.toContain("defaultRemotes");
  }, 30_000);

  test("a quoted credential in a planned path is redacted before serialization", async () => {
    const command = `git add 'api_key = "${QUOTED_SECRET}"'`;
    const inRepository = await enrich(await repository(), command, 24_000);
    const outside = await mkdtemp(join(tmpdir(), "approval-reviewer-nogit-"));
    temporaryDirectories.push(outside);
    const unavailable = await enrich(outside, command, 24_000);
    expect(unavailable.text).toContain('"status": "unavailable"');
    for (const result of [inRepository, unavailable]) {
      expect(result.text).toContain("GIT_STATE_ANALYSIS");
      expect(result.text).toContain("[REDACTED:credential]");
      expect(result.text).not.toContain(QUOTED_SECRET);
      expect(evidenceWith(result.text)).not.toContain(QUOTED_SECRET);
    }
  }, 30_000);

  test("a private key split over several planned paths stays redacted", async () => {
    const command = `git add -- '${KEY_BEGIN}' '${KEY_BODY}' '${KEY_END}'`;
    const inRepository = await enrich(await repository(), command, 24_000);
    const outside = await mkdtemp(join(tmpdir(), "approval-reviewer-nogit-"));
    temporaryDirectories.push(outside);
    const unavailable = await enrich(outside, command, 24_000);
    for (const result of [inRepository, unavailable]) {
      expect(result.text).toContain("GIT_STATE_ANALYSIS");
      expect(result.text).toContain("[REDACTED:pem]");
      expect(result.text).not.toContain(KEY_BODY);
      expect(evidenceWith(result.text)).not.toContain(KEY_BODY);
    }
  }, 30_000);

  test("a long file list cannot cut off the push destination", async () => {
    const directory = await repository();
    await addRemote(
      directory,
      "origin",
      "https://local.example.invalid/project.git",
    );
    const paths = Array.from({ length: 400 }, (_, index) => `f${index}.txt`);
    const command = `git add ${paths.join(" ")}; git push origin main`;
    const result = await enrich(directory, command, 1500);
    expect(result.text).toContain("remoteTargets");
    expect(result.text).toContain("https://local.example.invalid/project.git");
    expect(result.text).toContain("git_enrichment_truncated");
  }, 30_000);

  test("a long file list cannot cut off the discard targets", async () => {
    const directory = await repository();
    await Promise.all(
      Array.from({ length: 300 }, (_, index) =>
        writeFile(join(directory, `untracked-${index}.txt`), "u\n"),
      ),
    );
    const result = await enrich(directory, "git restore -- keep.txt", 1500);
    expect(result.text).toContain('"keep.txt"');
    expect(result.text).toContain("git_enrichment_truncated");
  }, 30_000);
});
