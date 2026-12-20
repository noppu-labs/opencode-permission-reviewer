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
    "cd /etc && { cd /tmp; true; } > passwd",
    "cd /etc && for f in a; do cd /tmp; done > hosts",
    "cd /etc && if cd /tmp; then :; fi > hosts",
    "cd /etc && ( cd /tmp ) > hosts",
    "cd /etc && cd /tmp > log",
  ])("a redirection opens where the command starts: %s", (command) => {
    expect(writeScope(command).external).toBe(true);
  });

  test.each([
    'cd "$(echo /etc)" && rm foo',
    'cd /etc && echo "$(rm foo)"',
    'cd /etc && echo "`rm foo`"',
    'cd /etc && { echo "$(rm foo)"; }',
  ])("a command substitution does not hide the directory: %s", (command) => {
    expect(writeScope(command).external).toBe(true);
  });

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
    const segments = defined(parsed.directorySegments);
    const owners = defined(parsed.effectiveOwners);
    const segmentOwners = defined(parsed.segmentOwners);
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
    const segments = defined(parseCommand(command).directorySegments);
    expect(segments.at(-1)?.[flag]).toBe(true);
  });

  test("a segment a command substitution adds is not one of them", () => {
    const parsed = parseCommand('cd "$(echo /etc)" && rm foo');
    expect(
      defined(parsed.directorySegments).map((segment) => segment.tokens),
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
  test("a padded command before the heredoc does not hide where it writes", () => {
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
