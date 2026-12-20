import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { lexSegments } from "../src/modules/analysis/shell/shell-scanner.ts";
import {
  type CommandDirectory,
  trackCommandDirectories,
} from "../src/modules/analysis/walk/command-directories.ts";
import {
  commandSegments,
  directorySegment,
  directorySegments,
} from "../src/modules/analysis/walk/command-segments.ts";
import { WALK_MOVERS } from "../src/modules/analysis/walk/directory-forms.ts";
import { mayMoveShell } from "../src/modules/analysis/walk/directory-gate.ts";
import {
  certain,
  dirs,
  either,
  entryOf,
  expectRmFooNotCertain,
  FUNCTION_OR_EVAL,
  shape,
} from "./command-directory-fixtures.ts";

describe("forms the tracker does not model are never certain", () => {
  // Each input runs its last `rm foo` somewhere other than a plain walk would say.
  test.each([
    "[[ a && cd ]] && rm foo",
    "cd /tmp || true; [[ a && cd ]] && rm foo",
    "cat <<E\nit's\nE\ncd /etc; echo \\'; rm foo",
    "cat <<E\nit's\nE\ncd /etc && echo \\' && rm foo",
    "cat <<E\nit's\nE\ncd /etc && rm a\ncat <<F\ndon't\nF\nrm foo",
    "cat <<'E'\nit's\nE\ncd /etc && rm a\ncat <<'F'\ndon't\nF\nrm foo",
    "cat <<-E\n\tit's\n\tE\ncd /etc && rm a\ncat <<F\ndon't\nF\nrm foo",
    'cat <<E\n"\nE\ncd /etc && rm a\ncat <<F\n"\nF\nrm foo',
    "{ cd /etc || exit; } > /no/x/y; rm foo",
    "{ cd /etc || exit; } 2>/no/x/y || rm foo",
    "if cd /etc; then :; else exit; fi > /no/x/y; rm foo",
    "cd /etc; { cd /w || exit; } 2>/no/x/y; rm foo",
    "cd /etc; if cd /w; then :; else exit; fi 2>/no/x/y; rm foo",
    "f() { g() { cd /etc; }; }; f; g; rm foo",
    "set -o physical; cd /etc/.. && rm foo",
    "! time cd /etc || rm foo",
    "if true; then f() { cd /etc; }; fi; f; rm foo",
    "if true; then f() { cd /etc; }; fi; f && rm foo",
    "{ f() { cd /etc; }; }; f && rm foo",
    "for i in 1; do f() { cd /etc; }; done; f && rm foo",
    "! f() { cd /etc; }; f && rm foo",
    "if true; then f() { cd /etc; rm a; }; fi; f && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    ": ${CDPATH:=/}; cd etc && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    ": ${CDPATH=/}; cd etc && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    "echo ${CDPATH:=/} >/dev/null; cd etc && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    ': "${CDPATH:=/}"; cd etc && rm foo',
    "g() { :; }; f() { g; }; g() { cd /etc; }; f && rm foo",
    "g() { :; }; f() { g; }; f; g() { cd /etc; }; f && rm foo",
    "for ((i=0;i<1;i++)) do cd /etc; done; rm foo",
    "if cd /x; then cat <<E\nelse\nE\nrm foo; fi",
    "cat <<E\nit's\nE\n. ./lib.sh && echo \\' && rm foo",
    "cat <<E\nit's\nE\ncmd=cd; $cmd /etc && echo \\' && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    "a=(${CDPATH:=/}); cd etc && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    "a=($(true) ${CDPATH:=/}); cd etc && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    "echo $(( 1 )) ${CDPATH:=/}; cd etc && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    "echo $(echo a) ${CDPATH:=/} ; cd etc && rm foo",
    "x=CD; y=PATH; declare $x$y=/; cd etc && rm foo",
    "x=CD; y=PATH; export $x$y=/; cd etc && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    "x=CDPAT; printf -v ${x}H /; cd etc && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    "x=CDPAT; read ${x}H <<< /; cd etc && rm foo",
    "x=CDPATH; declare -n r=$x; r=/; cd etc && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    "x=CDPAT; : $(( ${x}H = 1 )); cd etc && rm foo",
    "X=$(true) set -P; cd /etc/.. && rm foo",
    '[[ x == "]]" && cd ]] && rm foo',
    "cd /etc || exit 1 &\nrm foo",
    "{ cd /etc || exit 1; } &\n\nrm foo",
    "if true; then cd /etc || exit; fi &\nrm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    "echo ${x:-true && cd /etc && ls x} && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    "echo ${a}}${b:-true && cd /etc} && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    "cd /etc || echo ${x:-true && exit 0 && true}; rm foo",
    "echo `true && cd /etc && ls x` && rm foo",
    "echo '`'`true && cd /etc && echo x`'`' && rm foo",
    "echo \\``true && cd /etc && echo x`\\` && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    "echo ${x:-\\} && cd /etc && echo y} && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    'echo ${x:-"}" && cd /etc && echo y} && rm foo',
  ])("%p", expectRmFooNotCertain);
});

describe("a line break after & ends a background list", () => {
  test.each([
    "cd x || exit 1 &",
    "{ cd x || exit 1; } &",
    "if cd x; then :; else exit; fi &",
    "cd x && make &",
  ])("%p", (list) => {
    expect(dirs(`${list}\nrm foo`).at(-1)).toStrictEqual(
      dirs(`${list} rm foo`).at(-1),
    );
  });
});

describe("a line break after an operator keeps the list together", () => {
  // The tracker answers either directory for each of these. That is conservative: bash may
  // skip the `cd`, or run it in a pipeline's subshell, and then stays in /w.
  test.each([
    ["true ||\ncd /etc && rm foo", 2],
    ["a |\ncd /etc && rm foo", 2],
    ["if true ||\ncd /etc; then rm foo; fi", 2],
    ["if cd /etc; then true ||\nexit\nfi; rm foo", 4],
  ] as const)("%p", (command, index) => {
    expect(shape(dirs(command)[index])).toStrictEqual(either("/w", "/etc"));
  });
});

describe("common commands keep their directories", () => {
  test("cd then a command", () => {
    expect(dirs("cd repo && git status")[1]).toStrictEqual(certain("/w/repo"));
  });

  test("cd then a pipeline", () => {
    const entries = dirs("cd app && a | b");
    expect(entries[1]).toStrictEqual(certain("/w/app"));
    expect(entries[2]).toStrictEqual(certain("/w/app"));
  });

  test("cd or exit, then a command", () => {
    expect(dirs("cd x || exit 1; make")[2]).toStrictEqual(certain("/w/x"));
  });

  test("a subshell that cds leaves the next command where it was", () => {
    expect(dirs("(cd sub && make); ls")[3]).toStrictEqual(certain("/w"));
  });

  test("a here-document with no directory change anywhere", () => {
    expect(dirs("cat <<E\nx\nE\nrm foo").at(-1)).toStrictEqual(certain("/w"));
  });

  test("changing a variable cd reads, with no cd anywhere", () => {
    expect(dirs("HOME=/tmp/x curl x; rm foo")[1]).toStrictEqual(certain("/w"));
    expect(dirs("export CDPATH=/etc; set -P; rm foo")[2]).toStrictEqual(
      certain("/w"),
    );
  });

  test("a quote in a here-document body with no cd anywhere", () => {
    expect(dirs("cat <<E\nit's\nE\nrm foo").at(-1)?.kind).toBe("certain");
  });

  test("a closed expansion or command substitution keeps the directory", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    expect(dirs("echo ${x:-${y}} && cd app && make")[2]).toStrictEqual(
      certain("/w/app"),
    );
    expect(dirs("echo `pwd` && cd app && make")[2]).toStrictEqual(
      certain("/w/app"),
    );
    expect(
      dirs("cd app && TAG=`git describe --tags` && make")[2],
    ).toStrictEqual(certain("/w/app"));
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    expect(dirs("echo ${x:-a b} && cd app && make")[2]).toStrictEqual(
      certain("/w/app"),
    );
    expect(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
      dirs('echo "${x:-"a" && cd d && echo "b"}" && make')[1],
    ).toStrictEqual(certain("/w"));
  });

  test("the command holding a here-document keeps its directory", () => {
    expect(dirs("cd sub && cat <<E\nx\nE")[1]).toStrictEqual(certain("/w/sub"));
  });
});

describe("words that lost their quoting, options and glued names are never certain", () => {
  // Each input runs its `rm foo` somewhere a walk over token values alone would get wrong.
  test.each([
    'cd /etc || "{" true; rm foo; "}"',
    "cd /etc || \\{ true; rm foo; \\}",
    "cd /etc || $'{' true; rm foo; $'}'",
    'cd /nonexist && "{" true; rm foo; "}"',
    "cd /etc || >/dev/null { true; rm foo; >/dev/null }",
    "cd /nonexist && 2>/dev/null { true; rm foo; 2>/dev/null }",
    'if cd /etc; then "else"; rm foo; fi',
    "if cd /etc; then 2>/dev/null else; rm foo; fi",
    "declare CD{P,}ATH=/; cd etc && rm foo",
    "export H{O,}ME=/etc; cd ~ && rm foo",
    "printf -vHOME %s /etc; cd ~ && rm foo",
    "cd -P && rm foo",
    "cd -L && rm foo",
    "builtin cd -P && rm foo",
    "cd /nonexist || ! time exit; rm foo",
    'cd /nonexist || "time" exit; rm foo',
    "shopt -s extglob\ncd @(sub) || exit; rm foo",
    "cd link/../x && rm foo",
    'cd /nonexist && "{"; rm foo; "}"',
    "cd /nonexist && \\{; rm foo; \\}",
    "cd /nonexist && '{'; rm foo; '}'",
    "if cd /etc; then \\else; rm foo; fi",
    'cd /etc || "{"; rm foo; "}"',
    "declare H{O,}ME=/etc; cd ~ && rm foo",
    "shopt -s extglob\ncd @(sub) && rm foo",
    "shopt -s extglob\ncd sub && cd @(inner|zz) && rm foo",
  ])("%p", expectRmFooNotCertain);

  test("an exit after a timed command may not exit", () => {
    expect(
      shape(dirs("cd /nonexist || ! time exit; rm foo").at(-1)),
    ).toStrictEqual(either("/w", "/nonexist"));
  });

  test("cd -L still resolves its directory", () => {
    expect(dirs("cd -L sub && rm foo")[1]).toStrictEqual(certain("/w/sub"));
  });

  test("a set with plain options keeps the directory", () => {
    expect(dirs("set -euo pipefail; cd sub && rm foo")[2]).toStrictEqual(
      certain("/w/sub"),
    );
    expect(dirs("set -o physical; cd sub && rm foo")[2]?.kind).toBe("unknown");
  });

  test("a callback or history command makes later commands unknown", () => {
    for (const command of [
      "cd sub && readarray -C 'cd /;:' -c 1 a < f && rm foo",
      "cd sub && mapfile -tC cb -c 1 a < f && rm foo",
      "cd sub && fc -s x && rm foo",
    ])
      expect(dirs(command).at(-1)?.kind).toBe("unknown");
  });

  test("extglob changes how later words parse", () => {
    expect(
      dirs("shopt -s extglob\ncd @(sub) || exit; rm foo").at(-1)?.kind,
    ).toBe("unknown");
  });

  test("a parent-only cd stays certain", () => {
    expect(dirs("cd .. && rm foo")[1]).toStrictEqual(certain("/"));
  });

  test("climbing above the start directory stays exact", () => {
    const start = "/s/w";
    const at = (command: string, index: number): CommandDirectory | undefined =>
      trackCommandDirectories(directorySegments(command), start)[index];
    expect(at("cd ../sibling && rm foo", 1)).toStrictEqual(
      certain("/s/sibling"),
    );
    expect(at("cd .. && rm foo", 1)).toStrictEqual(certain("/s"));
    expect(at("cd ../.. && rm foo", 1)).toStrictEqual(certain("/"));
    expect(at("cd .. && cd ../x && rm foo", 2)).toStrictEqual(certain("/x"));
    expect(at("cd /s && cd ../x && rm foo", 2)).toStrictEqual(certain("/x"));
  });

  test("climbing out of a directory entered by name is unknown", () => {
    for (const command of [
      "cd a/../b && rm foo",
      "cd link && cd ../x && rm foo",
      "cd sub && cd ../sibling && rm foo",
      "cd /etc && cd ../x && rm foo",
      "cd /etc/../x && rm foo",
      "cd ~/../x && rm foo",
    ])
      expect(dirs(command).at(-1)?.kind).toBe("unknown");
  });
});

describe("reserved words in argument or prefixed positions", () => {
  // Each input runs its `rm foo` somewhere a walk trusting the word as a keyword would get wrong.
  test.each([
    "cd /etc || x=1 case; rm foo; x=1 esac",
    "cd /etc || command case; rm foo; command esac",
    "cd /etc || builtin case; rm foo; builtin esac",
    "cd /nonexist && command case; rm foo; command esac",
    "cd /etc || x=1 for; rm foo; x=1 done",
    "cd /etc || command for; rm foo; command done",
    "cd /etc || command select; rm foo; command done",
    "case x in x) cd /etc; command esac; rm foo;; esac",
    "if cd /etc; then command fi; rm foo; fi",
    "cd /etc || command {; rm foo; command }",
    "X=$(true) mapfile -C 'cd /;:' -c 1 a < lib.sh; rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    "y=; printf -vHO${y}ME %s /etc; cd ~ && rm foo",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell parameter expansion in the command under test, not a template
    'n=HO; printf -v"${n}ME" %s /etc; cd ~ && rm foo',
    "printf -v{x,H}OME %s /etc; cd ~ && rm foo",
    "printf -vH{O,O}ME %s /etc; cd ~ && rm foo",
    "printf -vCD{P,P}ATH %s /; cd etc && rm foo",
    "read -a{x,H}OME < lib.sh; cd ~ && rm foo",
    "declare -x {x,H}OME=/etc; cd ~ && rm foo",
    "export -- H{O,}ME=/etc; cd ~ && rm foo",
    "command declare H{O,}ME=/etc; cd ~ && rm foo",
    "x=1 declare H{O,}ME=/etc; cd ~ && rm foo",
    "builtin export H{O,}ME=/etc; cd ~ && rm foo",
    "declare H?ME=/etc; cd ~ && rm foo",
    "eval true; cd ~ && rm foo",
    "getopts a H{O,}ME; cd ~ && rm foo",
    "X=$(true) mapfile -C 'cd /;:' -c 1 a < f; rm foo",
    "cd sub && X=$(true) readarray -C 'cd /;:' -c 1 a < f && rm foo",
  ])("%p", expectRmFooNotCertain);

  test("a reserved word as an argument keeps the list exact", () => {
    for (const command of [
      "cd sub && ls 2>/dev/null ! x; rm foo",
      'cd sub && git commit -m "fi" ; rm foo',
    ])
      expect(shape(dirs(command).at(-1))).toStrictEqual(either("/w", "/w/sub"));
  });

  test("a brace-named for variable is not an assignment", () => {
    expect(
      dirs("for H{O,}ME in /etc; do :; done; cd ~ && rm foo").at(-1),
    ).toStrictEqual(certain(homedir()));
  });

  // A reserved word as an argument is data: the directory stays exact.
  test.each([
    "cd sub && find . \\( -name a -o -name b \\) -print && rm foo",
    "cd sub && find . \\! -name a && rm foo",
    'cd sub && echo "done" && rm foo',
    "cd sub && echo 'then' > log && rm foo",
    "cd sub && ls 2>/dev/null ! x && rm foo",
    'cd sub && git commit -m "fi" && rm foo',
    "cd sub && npm test 2>&1 | tail -5 && rm foo",
    "cd sub && rm foo > out.txt",
    "pushd sub > /dev/null && rm foo",
    "cd -- sub && rm foo",
  ])("%p stays certain", (command) => {
    const segments = directorySegments(command);
    const index = segments.findIndex((segment) =>
      segment.tokens.join(" ").includes("rm foo"),
    );
    expect(trackCommandDirectories(segments, "/w")[index]).toStrictEqual(
      certain("/w/sub"),
    );
  });
});

describe("common idioms keep their directories", () => {
  test("cd .. back out of a named directory", () => {
    const build = "cd build && cmake .. && make && cd .. && ./run.sh";
    expect(entryOf(build, "cmake ..")).toStrictEqual(certain("/w/build"));
    expect(entryOf(build, "make")).toStrictEqual(certain("/w/build"));
    expect(entryOf(build, "./run.sh")).toStrictEqual(certain("/w"));
    expect(entryOf("cd sub && cd .. && npm test", "npm test")).toStrictEqual(
      certain("/w"),
    );
    expect(entryOf("cd link/.. && ls", "ls")).toStrictEqual(certain("/w"));
    expect(entryOf("cd a/b && cd ../.. && ls", "ls")).toStrictEqual(
      certain("/w"),
    );
  });

  test("a redirected compound that leaves the directory alone", () => {
    expect(
      entryOf(
        "cd app && { npm test; npm run lint; } 2>&1 | tee log && git push",
        "git push",
      ),
    ).toStrictEqual(certain("/w/app"));
    expect(
      entryOf(
        'cd app && while IFS= read -r f; do echo "$f"; done < files.txt && npm test',
        "npm test",
      ),
    ).toStrictEqual(certain("/w/app"));
    expect(
      entryOf(
        'cd app && for f in a b; do wc -l "$f"; done > counts.txt && git add counts.txt',
        "git add counts.txt",
      ),
    ).toStrictEqual(certain("/w/app"));
    expect(
      entryOf("cd app && if true; then echo x; fi > out && make", "make"),
    ).toStrictEqual(certain("/w/app"));
  });

  test("a redirected compound that moves or exits stays unknown after it", () => {
    expect(entryOf("cd app && { cd sub; } > out && make", "make")?.kind).toBe(
      "unknown",
    );
    expect(
      entryOf("cd /etc && { exit; } 2>/no/x/y; rm foo", "rm foo")?.kind,
    ).toBe("unknown");
  });

  test("a loop keeps the reason of what made it unknown", () => {
    expect(
      entryOf('cd x && for i in 1 2; do echo a; eval "$y"; done', "do echo a"),
    ).toStrictEqual({ kind: "unknown", reason: FUNCTION_OR_EVAL });
    expect(
      entryOf("cd x && for i in 1 2; do echo a; cd b; done", "do echo a"),
    ).toStrictEqual({
      kind: "unknown",
      reason: "working directory changes inside a loop",
    });
  });

  test("segments without the lexer's flags are not trusted", () => {
    const bare = [{ tokens: ["cd", "/etc"] }];
    // @ts-expect-error a hand-built segment lacks the lexer's flags
    const answers = trackCommandDirectories(bare, "/w");
    expect(answers).toStrictEqual([
      {
        kind: "unknown",
        reason:
          "segments lack the lexer's flags, so the working directory is not tracked",
      },
    ]);
    const stripped = commandSegments("cd /etc || { true; rm foo; }").map(
      ({ tokens, preceding, endedBy }) => ({
        tokens,
        ...(preceding === undefined ? {} : { preceding }),
        ...(endedBy === undefined ? {} : { endedBy }),
      }),
    );
    expect(
      trackCommandDirectories(
        stripped as unknown as Parameters<typeof trackCommandDirectories>[0],
        "/w",
      ).every((entry) => entry.kind === "unknown"),
    ).toBe(true);
  });

  test("a relative start directory is not trusted", () => {
    expect(
      trackCommandDirectories(directorySegments("cd x && ls"), "w").every(
        (entry) => entry.kind === "unknown",
      ),
    ).toBe(true);
  });

  test("deeply nested loops finish in linear time", () => {
    const depth = 20000;
    const command = `${"while :; do ".repeat(depth)}cd a; ${"done; ".repeat(depth)}ls`;
    const segments = directorySegments(command);
    const started = performance.now();
    const entries = trackCommandDirectories(segments, "/w");
    expect(performance.now() - started).toBeLessThan(2000);
    expect(entries.length).toBe(segments.length);
  });
});

describe("the segment builder", () => {
  test("one lexed segment at a time gives what directorySegments gives", () => {
    const command = 'cd /etc || "{" true; cat <<E > out\nx\nE';
    const lexed = lexSegments(command, {
      tokensRemaining: Number.POSITIVE_INFINITY,
      substitutions: "skip",
    });
    expect(lexed.map(directorySegment)).toStrictEqual(
      directorySegments(command),
    );
    expect(directorySegments(command)[1]).toMatchObject({
      disguisedKeyword: true,
    });
    expect(directorySegments(command)[2]).toMatchObject({
      heredoc: true,
      redirected: true,
    });
    expect(directorySegments('echo `a && cd "~"')).toMatchObject([
      { splitExpansion: true, quotedTilde: false },
      { splitExpansion: false, quotedTilde: true },
    ]);
  });
});

describe("the lexical gate", () => {
  test("every word the walk moves or poisons at sends the command to the walk", () => {
    for (const word of WALK_MOVERS)
      expect(mayMoveShell(directorySegments(`true; ${word} x`))).toBe(true);
    expect(mayMoveShell(directorySegments("echo cd-like; make"))).toBe(true);
    expect(mayMoveShell(directorySegments("git status && make"))).toBe(false);
  });
});
