import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  directoryCandidates,
  prefixChangesDirectory,
  trackCommandDirectories,
} from "../src/modules/analysis/walk/command-directories.ts";
import { directorySegments } from "../src/modules/analysis/walk/command-segments.ts";
import {
  certain,
  dirs,
  either,
  entryOf,
  FUNCTION_OR_EVAL,
  rmFoo,
  shape,
} from "./command-directory-fixtures.ts";

const AMBIGUOUS_AFTER_CD =
  "working directory after cd is conditional or ambiguous";

describe("trackCommandDirectories", () => {
  test("a plain command is certain at the start", () => {
    expect(dirs("rm foo")).toStrictEqual([
      { kind: "certain", directory: "/w" },
    ]);
  });

  test("cd then && is certain", () => {
    expect(dirs("cd /etc && rm foo")[1]).toStrictEqual({
      kind: "certain",
      directory: "/etc",
    });
  });

  test("a line break after && keeps the list together", () => {
    expect(dirs("cd /etc &&\n rm foo")[1]).toStrictEqual({
      kind: "certain",
      directory: "/etc",
    });
    expect(dirs("cd /etc &&\n\n# note\n rm foo")[1]).toStrictEqual({
      kind: "certain",
      directory: "/etc",
    });
  });

  test("a line break after || keeps the old directory", () => {
    expect(dirs("cd /etc ||\n rm foo")[1]).toStrictEqual({
      kind: "certain",
      directory: "/w",
    });
  });

  test("a line break after a closed list still ends it", () => {
    expect(shape(rmFoo("cd /etc && true\nrm foo"))).toStrictEqual(
      either("/w", "/etc"),
    );
  });

  test("|| keeps the old directory", () => {
    expect(dirs("cd /etc || rm foo")[1]).toStrictEqual({
      kind: "certain",
      directory: "/w",
    });
  });

  test("; leaves both", () => {
    expect(dirs("cd /etc; rm foo")[1]).toStrictEqual({
      kind: "uncertain",
      candidates: ["/w", "/etc"],
      reason: AMBIGUOUS_AFTER_CD,
    });
  });

  test("relative cd chains", () => {
    expect(dirs("cd a && cd b && rm foo")[2]).toStrictEqual({
      kind: "certain",
      directory: "/w/a/b",
    });
  });

  test("unresolved target is unknown", () => {
    expect(dirs("cd $X && rm foo")[1]?.kind).toBe("unknown");
    expect(dirs("cd - && rm foo")[1]?.kind).toBe("unknown");
  });

  test("undefined start is unknown", () => {
    expect(
      trackCommandDirectories(directorySegments("rm foo"), undefined)[0]?.kind,
    ).toBe("unknown");
  });

  test("more than 8 candidates collapse to unknown", () => {
    const command = `${Array.from({ length: 8 }, (_, index) => `cd d${index + 1};`).join(" ")} rm foo`;
    expect(dirs(command).at(-1)?.kind).toBe("unknown");
  });

  test("directoryCandidates", () => {
    expect(
      directoryCandidates({ kind: "certain", directory: "/w" }),
    ).toStrictEqual(["/w"]);
    expect(
      directoryCandidates({
        kind: "uncertain",
        candidates: ["/w", "/etc"],
        reason: AMBIGUOUS_AFTER_CD,
      }),
    ).toStrictEqual(["/w", "/etc"]);
    expect(
      directoryCandidates({ kind: "unknown", reason: AMBIGUOUS_AFTER_CD }),
    ).toStrictEqual([]);
  });
});

describe("trackCommandDirectories across shell constructs", () => {
  test("cd behind a keyword is tracked", () => {
    const entries = dirs("if cd /etc; then rm foo; fi; rm bar");
    expect(entries[1]).toStrictEqual(certain("/etc"));
    expect(shape(entries[2])).toStrictEqual(either("/w", "/etc"));
    expect(shape(entries[3])).toStrictEqual(either("/w", "/etc"));
  });

  test("a failed condition keeps the old directory", () => {
    expect(dirs("if cd /etc; then :; else rm foo; fi")[2]).toStrictEqual(
      certain("/w"),
    );
  });

  test("! swaps success and failure", () => {
    expect(dirs("if ! cd /etc; then rm foo; fi")[1]).toStrictEqual(
      certain("/w"),
    );
  });

  test("builtin, command and time prefixes", () => {
    for (const command of [
      "builtin cd /etc && rm foo",
      "command cd /etc && rm foo",
    ])
      expect(dirs(command)[1]).toStrictEqual(certain("/etc"));
    // The tracker assumes `time` may run as the external program (bash 3.2 does after `!`), so
    // a timed cd may stay put.
    for (const command of [
      "time cd /etc && rm foo",
      "time -p cd /etc && rm foo",
    ])
      expect(shape(dirs(command)[1])).toStrictEqual(either("/w", "/etc"));
    expect(shape(dirs("! time cd /etc || rm foo")[1])).toStrictEqual(
      either("/w", "/etc"),
    );
    expect(dirs("command -v cd /etc && rm foo")[1]).toStrictEqual(
      certain("/w"),
    );
  });

  test("newline-separated commands", () => {
    expect(shape(dirs("cd /etc\nrm foo")[1])).toStrictEqual(
      either("/w", "/etc"),
    );
  });

  test("pushd and popd", () => {
    expect(dirs("pushd /etc && rm foo")[1]).toStrictEqual(certain("/etc"));
    expect(dirs("pushd /etc && popd && rm foo")[2]).toStrictEqual({
      kind: "unknown",
      reason: "popd target is not tracked",
    });
  });

  test("cd with no argument stays unknown", () => {
    expect(dirs("cd && rm foo")[1]).toStrictEqual({
      kind: "unknown",
      reason: "preceding cd target is unresolved",
    });
  });

  test("cd ~ and ~/x", () => {
    expect(dirs("cd ~ && rm foo")[1]).toStrictEqual(certain(homedir()));
    expect(dirs("cd ~/x && rm foo")[1]).toStrictEqual(
      certain(resolve(homedir(), "x")),
    );
    expect(dirs("cd $HOME/x && rm foo")[1]?.kind).toBe("unknown");
  });

  test("a quoted or escaped tilde is a directory named ~", () => {
    for (const command of ['cd "~" && rm foo', "cd \\~ && rm foo"])
      expect(dirs(command)[1]).toStrictEqual(certain("/w/~"));
    for (const command of ["cd '~/x' && rm foo", 'cd ~"/x" && rm foo'])
      expect(dirs(command)[1]).toStrictEqual(certain("/w/~/x"));
    expect(dirs('cd ~/"x y" && rm foo')[1]).toStrictEqual(
      certain(resolve(homedir(), "x y")),
    );
  });

  test("a home directory set in the command makes ~ unknown", () => {
    expect(dirs("HOME=/etc; cd ~ && rm foo")[2]?.kind).toBe("unknown");
  });

  test("a search path set in the command makes a relative cd unknown", () => {
    expect(dirs("CDPATH=/etc; cd sub && rm foo")[2]?.kind).toBe("unknown");
    expect(dirs("cd /etc && cd sub && rm foo")[2]).toStrictEqual(
      certain("/etc/sub"),
    );
  });

  test("the state after a list is the union", () => {
    expect(shape(dirs("cd /etc || true; rm foo")[2])).toStrictEqual(
      either("/w", "/etc"),
    );
    expect(shape(dirs("cd /tmp && true; rm foo")[2])).toStrictEqual(
      either("/w", "/tmp"),
    );
    expect(shape(dirs("cd /etc && rm a; rm b")[2])).toStrictEqual(
      either("/w", "/etc"),
    );
    expect(dirs("cd /etc || exit 1; rm foo")[2]).toStrictEqual(certain("/etc"));
  });

  test("exit in a pipeline or in the background does not end the path", () => {
    expect(shape(dirs("cd /etc || exit 1 | cat; rm foo")[3])).toStrictEqual(
      either("/w", "/etc"),
    );
    expect(shape(dirs("cd /etc || exit 1 & rm foo")[2])).toStrictEqual(
      either("/w", "/etc"),
    );
    expect(shape(dirs("cd /etc || return; rm foo")[2])).toStrictEqual(
      either("/w", "/etc"),
    );
  });

  test("mixed && and || lists track success and failure", () => {
    expect(shape(dirs("cd /etc || true && rm foo")[2])).toStrictEqual(
      either("/w", "/etc"),
    );
    expect(shape(dirs("cd /etc && true || rm foo")[2])).toStrictEqual(
      either("/w", "/etc"),
    );
    expect(shape(dirs("cd /a || cd /b && rm foo")[2])).toStrictEqual(
      either("/a", "/b"),
    );
    const candidates = shape(dirs("cd a && cd b || cd c; rm foo")[3]);
    expect(candidates).toMatchObject({ kind: "uncertain" });
    expect((candidates as { candidates: string[] }).candidates).toContain(
      "/w/c",
    );
  });

  test("a pipeline is one element of a list", () => {
    const entries = dirs("cd /x && a | b");
    expect(entries[1]).toStrictEqual(certain("/x"));
    expect(entries[2]).toStrictEqual(certain("/x"));
    expect(dirs("cd repo && a |& b && git push")[3]).toStrictEqual(
      certain("/w/repo"),
    );
  });

  test("cd inside a pipeline never moves a later command for certain", () => {
    expect(shape(dirs("a | cd /etc && rm foo")[2])).toStrictEqual(
      either("/w", "/etc"),
    );
    expect(shape(dirs("cd /etc | b; rm foo")[2])).toStrictEqual(
      either("/w", "/etc"),
    );
  });

  test("a brace group keeps the list it continues", () => {
    const entries = dirs("cd sub && { a; b; }; c");
    expect(entries[1]).toStrictEqual(certain("/w/sub"));
    expect(entries[2]).toStrictEqual(certain("/w/sub"));
    expect(shape(entries[4])).toStrictEqual(either("/w", "/w/sub"));
  });

  test("a coprocess runs in a subshell", () => {
    expect(dirs("coproc cd /etc && rm foo")[1]).toStrictEqual(certain("/w"));
    expect(dirs("coproc { cd /etc; }; rm foo")[2]).toStrictEqual(certain("/w"));
    expect(dirs("coproc X { cd /etc; }; rm foo")[2]).toStrictEqual(
      certain("/w"),
    );
  });

  test("eval, source and variable heads make the following directory unknown", () => {
    for (const command of [
      'eval "$X"; rm foo',
      "source ./env.sh; rm foo",
      ". ./env.sh; rm foo",
      "$CMD; rm foo",
    ])
      expect(dirs(command)[1]).toStrictEqual({
        kind: "unknown",
        reason: FUNCTION_OR_EVAL,
      });
  });

  test("an absolute cd after eval stays unknown", () => {
    expect(dirs('eval "$X"; cd /etc && rm foo')[2]).toStrictEqual({
      kind: "unknown",
      reason: FUNCTION_OR_EVAL,
    });
  });

  test("a trap action that changes directory makes later commands unknown", () => {
    expect(dirs('trap "cd /etc" DEBUG; cd /x && rm foo')[2]?.kind).toBe(
      "unknown",
    );
    expect(dirs('trap "rm -f tmp" EXIT; cd /x && rm foo')[2]).toStrictEqual(
      certain("/x"),
    );
  });

  test("a loop that cds is unknown inside", () => {
    const entry = dirs("while cd /etc; do rm foo; done")[1];
    expect(entry?.kind).toBe("unknown");
    expect(entry?.kind === "unknown" && entry.reason).toContain("loop");
    expect(dirs("for d in a b; do cd $d; rm foo; done")[2]?.kind).toBe(
      "unknown",
    );
    expect(dirs("for d in a b; do cd $d; done; rm foo")[3]?.kind).toBe(
      "unknown",
    );
  });

  test("a loop with no cd leaves the directory as it was", () => {
    expect(dirs("for d in a b; do rm $d; done; rm foo")).toStrictEqual(
      Array.from({ length: 4 }, () => certain("/w")),
    );
    const entries = dirs("cd /x && while read d; do rm $d; done; rm foo");
    expect(entries[2]).toStrictEqual(certain("/x"));
    expect(shape(entries[4])).toStrictEqual(either("/w", "/x"));
  });

  test("function bodies run where called", () => {
    expect(entryOf("f() { rm foo; }; f", "{ rm foo")).toStrictEqual(
      certain("/w"),
    );
    const command = "f() { cd /etc; }; f; rm foo";
    expect(entryOf(command, "{ cd /etc")?.kind).toBe("unknown");
    expect(rmFoo(command)).toStrictEqual({
      kind: "unknown",
      reason: FUNCTION_OR_EVAL,
    });
  });

  test("a function defined with the function keyword", () => {
    const command = "function f { cd /etc; }; f; rm foo";
    expect(entryOf(command, "function f { cd /etc")?.kind).toBe("unknown");
    expect(rmFoo(command)).toStrictEqual({
      kind: "unknown",
      reason: FUNCTION_OR_EVAL,
    });
  });

  test("a function definition makes later commands unknown once anything can move", () => {
    expect(rmFoo("f() { rm a; }; cd /x && f && rm foo")?.kind).toBe("unknown");
  });

  test("a function named like a builtin makes later commands unknown", () => {
    expect(rmFoo("cd() { :; }; cd /etc && rm foo")?.kind).toBe("unknown");
  });

  test("eval containing cd", () => {
    expect(rmFoo("eval 'cd /etc'; rm foo")?.kind).toBe("unknown");
  });

  test("subshell restores", () => {
    const command = "(cd /etc; rm foo); rm bar";
    expect(shape(entryOf(command, "rm foo"))).toStrictEqual(
      either("/w", "/etc"),
    );
    expect(entryOf(command, "rm bar")).toStrictEqual(certain("/w"));
  });

  test("a command substitution argument is not a command", () => {
    expect(rmFoo("echo $(pwd) cd /etc && rm foo")).toStrictEqual(certain("/w"));
    expect(rmFoo("X=$(pwd) cd /etc && rm foo")?.kind).not.toBe("certain");
  });

  test("case and nested if", () => {
    expect(
      shape(dirs("case x in a) cd /etc;; esac; rm foo").at(-1)),
    ).toStrictEqual(either("/w", "/etc"));
    expect(
      shape(dirs("case x in a) :;; (b) cd /etc && rm foo;; esac")[5]),
    ).toStrictEqual(certain("/etc"));
    expect(
      shape(dirs("case x in a) cd /etc;; b) rm foo;; esac")[3]),
    ).toStrictEqual(certain("/w"));
    expect(
      shape(dirs("if true; then if cd /etc; then :; fi; fi; rm foo")[5]),
    ).toStrictEqual(either("/w", "/etc"));
  });

  test("a case branch that falls through keeps the directory it reached", () => {
    expect(
      shape(dirs("case x in a) cd /etc;& b) rm foo;; esac")[3]),
    ).toStrictEqual(either("/w", "/etc"));
  });

  test("an alias or a disabled builtin makes later commands unknown", () => {
    expect(dirs("alias cd=pwd; cd /etc && rm foo")[2]?.kind).toBe("unknown");
    expect(dirs("enable -n cd; cd /etc && rm foo")[2]?.kind).toBe("unknown");
    expect(dirs("alias ll='ls -l'; cd /etc && rm foo")[2]?.kind).toBe(
      "unknown",
    );
  });

  test("! before a compound command does not negate the commands inside it", () => {
    expect(dirs("! { cd /etc && rm foo; }")[1]).toStrictEqual(certain("/etc"));
    expect(dirs("! if cd /etc; then rm foo; fi")[1]).toStrictEqual(
      certain("/etc"),
    );
  });

  test("a brace-expanded or glob command word may name any command", () => {
    expect(dirs("{cd,/etc} && rm foo")[1]?.kind).toBe("unknown");
    expect(dirs("cd /x; ./*.sh; cd /y && rm foo")[3]?.kind).toBe("unknown");
  });

  test("a glob in a cd target is unknown", () => {
    expect(dirs("cd /tm[p] && rm foo")[1]?.kind).toBe("unknown");
  });

  test("exit with more than a status may not end the path", () => {
    expect(shape(dirs("cd /etc || exit 1 2; rm foo")[2])).toStrictEqual(
      either("/w", "/etc"),
    );
    expect(shape(dirs("cd /etc || exit $X; rm foo")[2])).toStrictEqual(
      either("/w", "/etc"),
    );
    expect(dirs("cd /etc || exit $?; rm foo")[2]).toStrictEqual(
      certain("/etc"),
    );
  });

  test("a function that changes directory, defined inside a loop, makes the loop unknown", () => {
    expect(
      rmFoo("f() { :; }; for i in 1 2; do f; rm foo; f() { cd /etc; }; done")
        ?.kind,
    ).toBe("unknown");
  });

  test("a here-document after a directory change makes later commands unknown", () => {
    expect(
      dirs("if cd /x; then cat <<E\nelse\nE\nrm foo; fi").at(-2)?.kind,
    ).toBe("unknown");
    expect(dirs("cd /etc && cat <<E\nx\nE\nrm foo").at(-1)?.kind).toBe(
      "unknown",
    );
    expect(dirs("cat <<E\nx\nE\nrm foo").at(-1)).toStrictEqual(certain("/w"));
  });

  test("exit with a redirection may not end the path", () => {
    expect(
      shape(dirs("cd /etc || exit 1 > /dev/null; rm foo")[2]),
    ).toStrictEqual(either("/w", "/etc"));
  });

  test("setting CDPATH makes later commands unknown", () => {
    expect(dirs("CDPATH=/etc; cd ssh && rm foo")[2]?.kind).toBe("unknown");
    expect(dirs("export CDPATH=/etc; cd ssh && rm foo")[2]?.kind).toBe(
      "unknown",
    );
    expect(dirs("CDPATH=/etc; cd /x && rm foo")[2]?.kind).toBe("unknown");
  });

  test("a stray keyword makes a command with a cd unknown", () => {
    expect(dirs("cd /x && rm a; fi; rm foo")[3]?.kind).toBe("unknown");
    expect(dirs("rm a; fi; rm foo")[2]).toStrictEqual(certain("/w"));
  });

  test("keywords without a cd keep the start directory", () => {
    expect(
      dirs("if test -d x; then rm foo; else rm bar; fi; rm baz"),
    ).toStrictEqual(Array.from({ length: 5 }, () => certain("/w")));
  });

  test("seven candidates and the start fit, one more is unknown", () => {
    const seven = `${Array.from({ length: 7 }, (_, index) => `cd /d${index + 1};`).join(" ")} rm foo`;
    const last = dirs(seven).at(-1);
    expect(last?.kind).toBe("uncertain");
    expect(last?.kind === "uncertain" && last.candidates.length).toBe(8);
    const eight = `${Array.from({ length: 8 }, (_, index) => `cd /d${index + 1};`).join(" ")} rm foo`;
    expect(dirs(eight).at(-1)?.kind).toBe("unknown");
  });
});

describe("prefixChangesDirectory", () => {
  test.each([
    [["sudo", "-D", "/etc"]],
    [["sudo", "-D/etc"]],
    [["sudo", "--chdir", "/etc"]],
    [["sudo", "--chdir=/etc"]],
    [["sudo", "-i"]],
    [["sudo", "-iu", "builder"]],
    [["sudo", "--login"]],
    [["/usr/bin/sudo", "-u", "builder", "-D", "/etc"]],
    [["doas", "-D", "/etc"]],
    [["doas", "-i"]],
    [["doas", "--login"]],
    [["doas", "--chdir=/etc"]],
    [["env", "-C", "/etc"]],
    [["env", "-C/etc"]],
    [["env", "-iC", "/etc"]],
    [["env", "--chdir", "/etc"]],
    [["env", "--chdir=/etc"]],
    [["env", "--ch=/etc"]],
    [["nice", "env", "-C", "/etc"]],
    [["ssh", "h"]],
    [["chroot", "/r"]],
    [["docker", "run", "img"]],
    [["podman", "exec", "box"]],
    [["kubectl", "exec", "pod", "--"]],
    [["nsenter", "-t", "1"]],
    [["nsenter", "--root=/r"]],
    [["docker", "run", "-w", "/srv", "img"]],
    [["podman", "run", "-w", "/srv", "img"]],
    [["systemd-run", "--working-directory=/srv"]],
    [["su", "-c"]],
    [["runuser", "-u", "builder", "--"]],
    [["unshare", "--wd=/etc"]],
    [["unshare", "-w", "/etc"]],
    [["unshare", "--root=/r"]],
    [["unshare", "-R", "/r"]],
    [["run0", "--chdir=/etc"]],
    [["run0", "-D", "/etc"]],
    [["pkexec"]],
    [["pkexec", "--user", "builder"]],
  ])("%j changes the directory", (prefix) => {
    expect(prefixChangesDirectory(prefix)).toBe(true);
  });

  test.each([
    [[]],
    [["sudo"]],
    [["sudo", "-u", "builder"]],
    [["sudo", "-E"]],
    [["doas", "-u", "builder"]],
    [["nice"]],
    [["nice", "-n", "5"]],
    [["time"]],
    [["time", "-p"]],
    [["timeout", "5"]],
    [["nohup"]],
    [["env"]],
    [["env", "-i", "FOO=1"]],
    [["sh", "-c"]],
    [["unshare", "-m"]],
    [["run0", "-u", "builder"]],
  ])("%j keeps the directory", (prefix) => {
    expect(prefixChangesDirectory(prefix)).toBe(false);
  });
});
