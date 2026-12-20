import { describe, expect, test } from "bun:test";
import { analyzeCapability } from "../src/modules/analysis/capability/bash-analyzer.ts";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";
import type { CapabilityAssessment } from "../src/modules/analysis/capability/models/capability-types.ts";
import { trackCommandDirectories } from "../src/modules/analysis/walk/command-directories.ts";
import { defined } from "./helpers.ts";

const DIR = "/home/user/project";
const WT = "/home/user/project";

function assess(command: string): CapabilityAssessment {
  return analyzeCapability(parseCommand(command), DIR, WT);
}

interface WriteScope {
  workspace: boolean | "unknown";
  temporary: boolean | "unknown";
  external: boolean | "unknown";
}

function scopeOf(assessment: CapabilityAssessment): WriteScope {
  const { workspaceWrite, temporaryWrite, externalWrite } =
    assessment.writeEffects;
  return {
    workspace: workspaceWrite.value,
    temporary: temporaryWrite.value,
    external: externalWrite.value,
  };
}

function writeScope(command: string): WriteScope {
  return scopeOf(assess(command));
}

describe("write scope follows the command's directory", () => {
  test("a relative write after cd to a directory outside the workspace is external", () => {
    const scope = writeScope("cd /etc && rm foo");
    expect(scope.external).toBe(true);
    expect(scope.workspace).not.toBe(true);
  });

  test("a relative write after cd to a temporary directory is temporary", () => {
    const scope = writeScope("cd /tmp && rm foo");
    expect(scope.temporary).toBe(true);
    expect(scope.workspace).not.toBe(true);
    expect(scope.external).not.toBe(true);
  });

  test("a relative write after cd into the workspace stays in the workspace", () => {
    const scope = writeScope("cd sub && rm foo");
    expect(scope.workspace).toBe(true);
    expect(scope.external).not.toBe(true);
  });

  test("a cd that may fail leaves both directories possible", () => {
    const scope = writeScope("cd /etc; rm foo");
    expect(scope.workspace).toBe(true);
    expect(scope.external).toBe(true);
  });

  test("a command that runs only when cd fails stays where it started", () => {
    const scope = writeScope("cd /etc || rm foo");
    expect(scope.workspace).toBe(true);
    expect(scope.external).not.toBe(true);
  });

  test("a relative write with no directory change is unchanged", () => {
    const scope = writeScope("rm foo");
    expect(scope.workspace).toBe(true);
    expect(scope.external).not.toBe(true);
    expect(scope.temporary).not.toBe(true);
  });

  test("an absolute target keeps its own scope after a cd", () => {
    const scope = writeScope("cd /etc && rm /home/user/project/x");
    expect(scope.workspace).toBe(true);
    expect(scope.external).not.toBe(true);
  });

  test.each([
    "cd /etc && echo x > foo",
    "cd /etc && cat > foo <<'EOF'\nx\nEOF",
    "if cd /etc; then rm foo; fi",
    "f() { cd /etc; }; f; rm foo",
    "cd /etc && sort -o foo bar",
    "cd /etc && cp a foo",
    "cd /etc && find . -delete",
    "cd /etc && tee foo",
  ])("%s writes outside the workspace", (command) => {
    expect(writeScope(command).external).toBe(true);
  });

  test.each(["cd /etc && rm -- -x", "cd /etc && cp"])(
    "a write with no named target after a cd lands there: %s",
    (command) => {
      const scope = writeScope(command);
      expect(scope.external).toBe(true);
      expect(scope.workspace).not.toBe(true);
    },
  );

  test.each(["rm -- -x", "cp"])(
    "a write with no named target and no cd stays in the workspace: %s",
    (command) => {
      const scope = writeScope(command);
      expect(scope.workspace).toBe(true);
      expect(scope.external).not.toBe(true);
    },
  );

  test("a heredoc output target is recorded where its command runs", () => {
    const scope = writeScope("cd /etc && cat > foo <<'EOF'\nx\nEOF");
    expect(scope.external).toBe(true);
    expect(scope.workspace).not.toBe(true);
  });

  test("pushd moves the directory a relative write lands in", () => {
    const scope = writeScope("pushd /etc && rm foo");
    expect(scope.external).toBe(true);
    expect(scope.workspace).not.toBe(true);
  });

  test.each([
    ["cd /etc || true; rm foo", "external"],
    ["cd /tmp && true; rm foo", "temporary"],
    ["cd /etc && rm a; rm b", "external"],
  ] as const)(
    "after the list in %s both directories stay possible",
    (command, other) => {
      const scope = writeScope(command);
      expect(scope.workspace).toBe(true);
      expect(scope[other]).toBe(true);
    },
  );

  test.each([
    "cd /etc && bash <<'EOF'\nrm foo\nEOF",
    "bash <<'EOF'\ncd /etc; rm foo\nEOF",
  ])(
    "a command a heredoc body runs is unresolved when anything changes directory: %s",
    (command) => {
      expect(writeScope(command).external).toBe(true);
    },
  );

  test("a heredoc body command keeps the session directory when nothing changes directory", () => {
    const scope = writeScope("bash <<'EOF'\nrm foo\nEOF");
    expect(scope.workspace).toBe(true);
    expect(scope.external).not.toBe(true);
  });

  test.each([
    "cd /etc && { cd /tmp; true; } > out",
    "cd /etc && for f in a; do cd /tmp; done > out",
    "cd /etc && if cd /tmp; then :; fi > out",
    "cd /etc && ( cd /tmp ) > out",
    "cd /etc && cd /tmp > log",
  ])("a redirection opens where the command starts: %s", (command) => {
    expect(writeScope(command).external).toBe(true);
  });

  test.each([
    'cd "$(echo /etc)" && rm foo',
    'cd /etc && echo "$(rm foo)"',
    'cd /etc && echo "`rm foo`"',
    'cd /etc && { echo "$(rm foo)"; }',
  ])(
    "a command substitution runs in its command's directory: %s",
    (command) => {
      expect(writeScope(command).external).toBe(true);
    },
  );

  test("a cd inside a command substitution leaves the shell where it was", () => {
    const scope = writeScope('echo "$(cd /etc)"; rm foo');
    expect(scope.workspace).toBe(true);
  });

  test("a worktree of / names no extra workspace", () => {
    expect(
      analyzeCapability(parseCommand("rm /etc/x"), "/home/u", "/").writeEffects
        .externalWrite.value,
    ).toBe(true);
  });

  test("a starting directory outside the workspace makes a relative write external", () => {
    const scope = scopeOf(
      analyzeCapability(parseCommand("rm foo"), "/proj", "/proj", {
        start: { directory: "/etc" },
      }),
    );
    expect(scope.external).toBe(true);
    expect(scope.workspace).not.toBe(true);
  });

  test("an unknown starting directory leaves a relative write unresolved", () => {
    const scope = scopeOf(
      analyzeCapability(parseCommand("rm foo"), "/proj", "/proj", {
        start: { directory: undefined, reason: "x" },
      }),
    );
    // A fact that is not established reads "unknown", so only `true` says the
    // write may land outside the workspace.
    expect(scope.external).toBe(true);
  });
});

describe("directory owners line up with the parsed segments", () => {
  test.each([
    "rm foo",
    "cd /etc && rm foo; rm bar",
    'cd "$(echo /etc)" && rm foo',
    'echo "$(cd /a; rm b)" "`rm c`"; rm d',
    "sh -c 'cd /etc && rm foo' > out",
    "cd /etc && bash <<'EOF'\nrm foo\nEOF",
    "cat <<'A' > x; ssh h <<'B'\nrm y\nB\nA\nrm z",
    "f() { cd /etc; }; f; ( cd /tmp ) > log; { rm a; } 2> err",
    "for f in a b; do cd $f; done > out; if true; then rm x; fi",
  ])("%s", (command) => {
    const parsed = parseCommand(command);
    const {
      directorySegments: segments,
      effectiveOwners: owners,
      segmentOwners,
    } = defined(parsed.directories);
    expect(trackCommandDirectories(segments, DIR)).toHaveLength(
      segments.length,
    );
    expect(owners).toHaveLength(parsed.effective.length);
    expect(segmentOwners).toHaveLength(parsed.segmentRedirections.length);
    for (const owner of [...owners, ...segmentOwners]) {
      expect(owner).toBeGreaterThanOrEqual(-1);
      expect(owner).toBeLessThan(segments.length);
    }
  });
});

describe("directory segments keep the lexer's flags", () => {
  test.each([
    ["{ cd /tmp; true; } > out", "redirected"],
    ["for f in a; do cd /tmp; done > f", "redirected"],
    ['cd /etc || "}" true', "disguisedKeyword"],
  ] as const)("the last segment of %s is %s", (command, flag) => {
    const segments = defined(
      parseCommand(command).directories,
    ).directorySegments;
    expect(segments.at(-1)?.[flag]).toBe(true);
  });

  test("a segment a command substitution adds is not one of them", () => {
    const parsed = parseCommand('cd "$(echo /etc)" && rm foo');
    expect(
      defined(parsed.directories).directorySegments.map(
        (segment) => segment.tokens,
      ),
    ).toEqual([
      ["cd", "$(echo /etc)"],
      ["rm", "foo"],
    ]);
  });
});

describe("a target that starts with an expansion keeps the session-root reading", () => {
  const forms = [
    "$HOME/x",
    '"$HOME"/x',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template
    "${HOME}/x",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template
    "${X:-$HOME/x}",
    "$(echo /srv/x)",
    "`echo /srv/x`",
    "~user/x",
    "~/x",
    "{/srv/x,y}",
  ];
  const scopes = ["workspace", "temporary", "external"] as const;

  test.each(
    forms.flatMap((target) => [
      [target, "cd /tmp", "temporary"] as const,
      [target, "cd /srv", "external"] as const,
    ]),
  )("%s after %s", (target, cd, landed) => {
    const alone = writeScope(`echo x > ${target}`);
    const moved = writeScope(`${cd} && echo x > ${target}`);
    for (const scope of scopes)
      if (alone[scope] === true) expect(moved[scope]).toBe(true);
    if (!target.startsWith("~/")) expect(moved[landed]).toBe(true);
  });
});

describe("a heredoc output target is matched only to the heredoc's own command", () => {
  test("a long command before a heredoc keeps the heredoc's directory", () => {
    const filler = Array.from({ length: 20000 }, (_, i) => `a${i}`).join(" ");
    const scope = writeScope(
      `echo hi > out.txt; cd /srv && echo ${filler}; cat > out.txt <<'X'\nx\nX`,
    );
    expect(scope.external).toBe(true);
  });

  test("an earlier write to the same name does not stand in for the heredoc's", () => {
    const scope = writeScope(
      "echo hi > out.txt; cd /srv && cat > out.txt <<'X'\nx\nX",
    );
    expect(scope.workspace).toBe(true);
    expect(scope.external).toBe(true);
  });
});

describe("a wrapper's directory option before its split string", () => {
  test.each([
    "env -C /etc -S 'rm foo'",
    "env --chdir=/etc --split-string='rm foo'",
    "env -C /etc -S 'sh -c \"rm foo\"'",
  ])("%s may write outside the workspace", (command) => {
    expect(writeScope(command).external).toBe(true);
  });

  test("a split string run in the workspace may write there", () => {
    expect(
      writeScope(`cd /tmp && env -C ${DIR}/sub -S 'rm foo'`).workspace,
    ).toBe(true);
  });
});

describe("a bash that reads a startup file", () => {
  test.each([
    "BASH_ENV=./start.sh bash -c 'rm foo'",
    "cd /tmp && BASH_ENV=./start.sh bash -c 'rm foo'",
    "env BASH_ENV=./start.sh bash -c 'rm foo'",
    "export BASH_ENV=./start.sh; bash -c 'rm foo'",
    "declare -x BASH_ENV=./start.sh; bash -c 'rm foo'",
    "BASH_ENV=./start.sh; export BASH_ENV; bash -c 'rm foo'",
    "cd /tmp && export BASH_ENV=./start.sh; bash -c 'echo x > foo'",
    "BASH_ENV=./start.sh bash <<< 'rm foo'",
    "bash -l -c 'rm foo'",
    "bash --login -c 'rm foo'",
    "bash -i -c 'rm foo'",
    "bash -lc 'rm foo'",
    "cd /tmp && bash -ic 'rm foo'",
  ])("%s rules out neither the workspace nor outside it", (command) => {
    const scope = writeScope(command);
    expect(scope.workspace).toBe(true);
    expect(scope.external).toBe(true);
  });

  test.each([
    "BASH_ENV=./start.sh sh -c 'rm foo'",
    "bash -ec 'rm foo'",
    "bash -euxo pipefail -c 'rm foo'",
  ])("%s keeps the start directory", (command) => {
    expect(writeScope(command)).toStrictEqual({
      workspace: true,
      temporary: "unknown",
      external: "unknown",
    });
  });
});

describe("a command string the analysis stops short in", () => {
  test("its commands may run anywhere", () => {
    const deep = "timeout 1 ".repeat(40);
    expect(writeScope(`sh -c 'rm foo; ${deep}rm bar'`).external).toBe(true);
  });
});

describe("a relative target from an unknown directory", () => {
  test.each(['cd "$D" && rm ../x', "sh -c 'cd /etc; rm ../x'"])(
    "%s may land in the workspace or outside it",
    (command) => {
      const scope = writeScope(command);
      expect(scope.workspace).toBe(true);
      expect(scope.external).toBe(true);
    },
  );
});

describe("a git mutation writes where git runs", () => {
  test("git -C to a directory outside the workspace writes outside it and may write the workspace repository", () => {
    const assessment = assess("git -C /etc add foo");
    expect(assessment.writeEffects.externalWrite.value).toBe(true);
    expect(assessment.writeEffects.workspaceWrite.value).toBe(true);
    expect(assessment.git.possible.value).toBe(true);
  });

  test.each([
    ["git -C sub add foo", "workspace"],
    ["git -C sub -C .. add foo", "workspace"],
    ["git add foo", "workspace"],
  ] as const)("%s writes in the %s only", (command, scope) => {
    const written = writeScope(command);
    expect(written[scope]).toBe(true);
    for (const other of ["workspace", "temporary", "external"] as const)
      if (other !== scope) expect(written[other]).not.toBe(true);
  });

  // The directory may be a linked worktree whose repository lives in the workspace.
  test.each([
    ["git -C /tmp/x commit -m m", "temporary"],
    ["cd /tmp && git -C sub add foo", "temporary"],
    ["git -C /etc -C /tmp/x add foo", "temporary"],
    ["cd /etc && git add foo", "external"],
    ["git -C /etc -C sub add foo", "external"],
    ["cd /tmp && git -C /etc commit -m m", "external"],
    ["git -C /tmp/lw add f", "temporary"],
    ["cd /tmp/lw && git commit -m m", "temporary"],
    ["git -C /srv/lw tag v1", "external"],
  ] as const)(
    "%s writes in the %s and may write the workspace repository",
    (command, scope) => {
      const written = writeScope(command);
      expect(written[scope]).toBe(true);
      expect(written.workspace).toBe(true);
      for (const other of ["temporary", "external"] as const)
        if (other !== scope) expect(written[other]).not.toBe(true);
    },
  );

  test.each([
    "git -C $X add foo",
    "git -C ~/repo add foo",
    "git -C ~builder add foo",
    "git --git-dir=/etc/repo.git add foo",
    "git --work-tree=/etc add foo",
    "git -c core.worktree=/etc add foo",
    "GIT_DIR=/etc/repo.git git add foo",
    "GIT_WORK_TREE=/etc git add foo",
    "GIT_INDEX_FILE=/etc/index git add foo",
    "env GIT_DIR=/etc/repo.git git add foo",
    "export GIT_WORK_TREE=/etc; git add foo",
    "cd /tmp && GIT_DIR=/etc/repo.git git commit -m m",
    "cd /etc; git add foo",
    "sh -c 'cd /etc && git add foo'",
    "env -C /etc git add foo",
    "git -C /home/use[r]/project add foo",
    "git -C /srv -C ../home/use[r]/project add foo",
  ])("%s rules out neither the workspace nor outside it", (command) => {
    const scope = writeScope(command);
    expect(scope.workspace).toBe(true);
    expect(scope.external).toBe(true);
  });

  test("git in a command string that moves into the workspace may write there", () => {
    expect(
      writeScope(`cd /tmp && sh -c 'cd ${DIR}/sub && git add foo'`).workspace,
    ).toBe(true);
  });

  test.each([
    "git init /etc/repo",
    "git -C /tmp init /etc/repo",
    "git init --separate-git-dir=/etc/repo.git repo",
    "git clone https://example.com/r.git /etc/repo",
    "git worktree add /etc/tree",
  ])("%s writes the directory it names", (command) => {
    expect(writeScope(command).external).toBe(true);
  });

  test.each([
    "git init $X/repo",
    "git worktree add ~builder/tree",
    'git clone https://example.com/r.git "$(echo /srv)/repo"',
    "git init /home/user/[p]roject/x",
    "cd /tmp && git init /home/user/[p]roject/x",
    "git -C /tmp init /home/user/[p]roject/x",
  ])("%s names a directory that may be anywhere", (command) => {
    const scope = writeScope(command);
    expect(scope.workspace).toBe(true);
    expect(scope.external).toBe(true);
  });

  test("git init names a directory under the one it runs in", () => {
    const scope = writeScope("cd /tmp && git init repo");
    expect(scope.temporary).toBe(true);
    expect(scope.workspace).toBe(true);
    expect(scope.external).not.toBe(true);
  });

  test("git push still writes outside the workspace", () => {
    expect(writeScope("git push")).toStrictEqual({
      workspace: "unknown",
      temporary: "unknown",
      external: true,
    });
  });

  test.each(["git -C /etc status", "cd /etc && git log", "git -C $X diff"])(
    "read-only %s records no write",
    (command) => {
      expect(writeScope(command)).toStrictEqual({
        workspace: "unknown",
        temporary: "unknown",
        external: "unknown",
      });
    },
  );
});

describe("writers that name their targets as operands or option values", () => {
  const scopes = ["workspace", "temporary", "external"] as const;
  type Scope = (typeof scopes)[number];

  function expectOnly(command: string, landed: readonly Scope[]): void {
    const scope = writeScope(command);
    for (const name of scopes)
      if (landed.includes(name)) expect(scope[name]).toBe(true);
      else expect(scope[name]).not.toBe(true);
  }

  // Each writer records its own write, so the line keeps it after a later cd.
  test.each([
    ["mkdir -p out && cd /tmp && echo x > f", "temporary"],
    ["touch a; cd /tmp && echo x > f", "temporary"],
    ["mkdir out; cd /srv && echo x > f", "external"],
  ] as const)(
    "%s records the workspace write and the write after the cd, in the %s",
    (command, landed) => {
      expectOnly(command, ["workspace", landed]);
    },
  );

  const writers = [
    "touch x.txt",
    "mkdir out",
    "mkdir -p out/sub",
    "mkdir -m 755 out",
    "sed -i s/a/b/ f",
    "sed -i.bak s/a/b/ f",
    "sed -ibak s/a/b/ f",
    "sed --in-place=.bak s/a/b/ f",
    "sed -i -e s/a/b/ f",
    "sed -n -i -f script.sed f",
    "perl -i -pe s/a/b/ f",
    "perl -pi -e s/a/b/ f",
    "perl -i.bak -ne print f",
    "tar -xf a.tar",
    "tar xzf a.tar",
    "tar -xzf a.tar",
    "tar --extract --file a.tar",
    "unzip a.zip",
  ];

  test.each(writers)("%s writes in the workspace", (command) => {
    expectOnly(command, ["workspace"]);
  });

  test.each(writers)(
    "%s writes in the temporary directory after cd /tmp",
    (command) => {
      expectOnly(`cd /tmp && ${command}`, ["temporary"]);
    },
  );

  test.each(writers)(
    "%s writes outside the workspace after cd /etc",
    (command) => {
      expectOnly(`cd /etc && ${command}`, ["external"]);
    },
  );

  test.each(writers)(
    "%s from an unknown directory may write anywhere",
    (command) => {
      const scope = writeScope(`cd "$D" && ${command}`);
      expect(scope.workspace).toBe(true);
      expect(scope.external).toBe(true);
    },
  );

  // tar also writes where it runs: a member named before a -C lands there.
  test.each([
    ["tar -xf a.tar -C out", ["workspace"]],
    ["tar -xf a.tar -C /tmp/out", ["workspace", "temporary"]],
    ["tar -xf a.tar -C /srv/out", ["workspace", "external"]],
    ["tar -C /srv/out -xf a.tar", ["workspace", "external"]],
    ["tar -xf a.tar -C/srv/out", ["workspace", "external"]],
    ["tar -xf a.tar --directory=/srv/out", ["workspace", "external"]],
    ["tar -xf a.tar --directory /srv/out", ["workspace", "external"]],
    ["tar xfC a.tar /srv/out", ["workspace", "external"]],
    [
      "tar -xf a.tar -C /srv -C ../home/user/project/out",
      ["workspace", "external"],
    ],
    ["cd /srv && tar -xf a.tar -C /tmp/out", ["temporary", "external"]],
    ["cd /tmp && tar -xf a.tar -C out", ["temporary"]],
    ["unzip a.zip -d out", ["workspace"]],
    ["unzip a.zip -d /tmp/out", ["temporary"]],
    ["unzip a.zip -d /srv/out", ["external"]],
    ["unzip -d /srv/out a.zip", ["external"]],
    ["unzip -d/srv/out a.zip", ["external"]],
    ["unzip -qd /srv/out a.zip", ["external"]],
    ["unzip a.zip -x x.txt -d /srv/out", ["external"]],
    ["cd /srv && unzip a.zip -d /tmp/out", ["temporary"]],
    ["cd /tmp && unzip a.zip -d out", ["temporary"]],
  ] as const)("%s writes in the %s", (command, landed) => {
    expectOnly(command, landed);
  });

  // Each row also runs after cd /tmp, where its workspace write lands in the temporary directory.
  const runDirectoryRows: readonly (readonly [string, readonly Scope[]])[] = [
    ["tar -xf a.tar m -C /srv/out", ["workspace", "external"]],
    ["tar xf a.tar m -C /srv/out", ["workspace", "external"]],
    ["tar -xf a.tar --exclude -C /srv/out m", ["workspace", "external"]],
    ["unzip a.zip m -l", ["workspace"]],
    ["unzip a.zip -x -l", ["workspace"]],
    ["unzip -l-l a.zip", ["workspace"]],
    ["ls | xargs touch", ["workspace"]],
    ["ls | xargs mkdir", ["workspace"]],
    ["grep -rl a . | xargs sed -i s/a/b/", ["workspace"]],
    ["ls | xargs perl -pi -e s/a/b/", ["workspace"]],
    ["touch", ["workspace"]],
    ['mkdir "~/x"', ["workspace"]],
    ["touch '$X'", ["workspace"]],
    ["tar -xf a.tar -C '~'", ["workspace"]],
    ["sed -i '' 's/[0-9]*$/x/' f", ["workspace"]],
    ["perl -dpi -e s/a/b/ f", ["workspace"]],
  ];

  test.each(
    runDirectoryRows.flatMap(([command, landed]) => [
      [command, landed],
      [
        `cd /tmp && ${command}`,
        [
          ...new Set(
            landed.map((scope) =>
              scope === "workspace" ? "temporary" : scope,
            ),
          ),
        ],
      ],
    ]),
  )("%s writes in the %s", (command, landed) => {
    expectOnly(command as string, landed as readonly Scope[]);
  });

  test.each([
    "touch x.txt /srv/x.txt",
    "touch -c /srv/x.txt",
    "touch -r ref -- /srv/x.txt",
    "touch x.txt -d now /srv/x.txt",
    "mkdir -m 755 /srv/out",
    "mkdir --mode=755 /srv/out",
    "sed -i s/a/b/ x.txt /srv/x.txt",
    "sed -ie s/a/b/ /srv/x.txt",
    "sed -i -- s/a/b/ /srv/x.txt",
    "sed s/a/b/ -i /srv/x.txt",
    "perl -pi.bak -e s/a/b/ /srv/x.txt",
    "perl -0777 -pi -e s/a/b/ /srv/x.txt",
    "perl -lpi -e s/a/b/ /srv/x.txt",
    "perl -I lib -pi -e s/a/b/ /srv/x.txt",
    "perl -i -p script.pl /srv/x.txt",
    "perl -pie s/a/b/ /srv/x.txt",
    "tar -xf a.tar --one-top-level=/srv/out",
    "sed -i'/srv/bak/*' s/a/b/ x.txt",
    "perl -pi'/srv/bak/*' -e s/a/b/ x.txt",
  ])("%s writes outside the workspace", (command) => {
    expect(writeScope(command).external).toBe(true);
  });

  test.each([
    "touch $X/x.txt",
    "touch ~builder/x.txt",
    "touch /home/user/[p]roject/x.txt",
    "touch ../*/x.txt",
    "mkdir $(echo out)",
    "sed -i s/a/b/ {f,/srv/x.txt}",
    "tar -xf a.tar -C $X",
    "tar -xPf a.tar",
    "tar -xf a.tar --absolute-names -C out",
    "unzip a.zip -d $X",
    "unzip -: a.zip",
    "tar -xf a.tar -L -C /srv/out",
    "tar xsf a.tar -C /srv/out",
    'touch "$X"',
    'cd /tmp && touch "$X"',
  ])("%s may write in the workspace or outside it", (command) => {
    const scope = writeScope(command);
    expect(scope.workspace).toBe(true);
    expect(scope.external).toBe(true);
  });

  test.each([
    "sed s/a/b/ f",
    "sed -n p /srv/x.txt",
    "tar -tf a.tar",
    "tar -tvf a.tar -C /srv",
    "unzip -l a.zip",
    "unzip -t a.zip -d /srv/out",
  ])("%s records no write", (command) => {
    expect(writeScope(command)).toStrictEqual({
      workspace: "unknown",
      temporary: "unknown",
      external: "unknown",
    });
  });

  test.each(["perl -e 1 /srv/x.txt", "perl -pe s/a/b/ /srv/x.txt"])(
    "%s runs code and records no write",
    (command) => {
      const assessment = assess(command);
      expect(assessment.executesCode.value).toBe(true);
      expect(scopeOf(assessment).external).not.toBe(true);
    },
  );

  test("perl -i keeps its code execution", () => {
    const assessment = assess("perl -pi -e s/a/b/ f");
    expect(assessment.executesCode.value).toBe(true);
    expect(assessment.createsAdHocCode.value).toBe(true);
    expect(assessment.writeEffects.workspaceWrite.value).toBe(true);
  });
});
