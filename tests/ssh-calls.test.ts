import { expect, test } from "bun:test";
import {
  allowOneRead,
  newRemoteReads,
} from "../src/modules/analysis/ssh/ssh-remote-reads.ts";
import { sshStdinUse } from "../src/modules/analysis/ssh/ssh-remote-stdin.ts";
import { directorySegments } from "../src/modules/analysis/walk/command-segments.ts";
import { sshCalls } from "../src/modules/evidence/ssh/ssh-call.ts";
import { callStdin } from "../src/modules/evidence/ssh/ssh-call-stdin.ts";

test.each([
  ["ssh $(cat host) bash", ["ssh $ bash"]],
  ["ssh $(user)@h ls", ["ssh $@h ls"]],
  [
    "ssh a $(ssh b $(ssh c) d) e; ssh f",
    ["ssh a $ e", "ssh b $ d", "ssh c", "ssh f"],
  ],
  ["env $(x) ssh h", ["env $ ssh h"]],
  ["f() { ssh h; }", ["{ ssh h"]],
  ["case $(x) in a) ssh h;; esac", ["ssh h"]],
  ["(ssh h) ; ls", ["ssh h"]],
  ["ssh $(a", ["ssh $"]],
])("the calls of %s", (command, expected) => {
  const calls = [...sshCalls(directorySegments(command)).values()];
  expect(calls.map(({ readings }) => readings[0]?.join(" "))).toEqual(expected);
});

test.each(["ssh $(a) ", "ssh $(a) <p ", "ssh $(ssh ", "ssh h;", "x $(ssh) "])(
  "each word of %p repeated is in one call at most",
  (unit) => {
    const segments = directorySegments(unit.repeat(2000));
    const words = (lists: ReadonlyArray<readonly string[]>): number =>
      lists.reduce((sum, list) => sum + list.length, 0);
    const calls = [...sshCalls(segments).values()];
    expect(
      words(calls.map(({ readings }) => readings[0] ?? [])),
    ).toBeLessThanOrEqual(words(segments.map(({ tokens }) => tokens)));
  },
);

test("a word that may be the rest of a target is read both ways, up to a limit", () => {
  const readingsOf = (command: string): string[] => {
    const [call] = [...sshCalls(directorySegments(command)).values()];
    return (call?.readings ?? []).map((words) => words.join(" "));
  };
  expect(readingsOf("ssh h bash > $(a)/x-$(b).log")).toEqual([
    "ssh h bash /x-$ .log",
    "ssh h bash .log",
    "ssh h bash /x-$",
    "ssh h bash",
  ]);
  expect(readingsOf("ssh h bash $(a) x")).toEqual(["ssh h bash $ x"]);
  expect(readingsOf(`ssh h ${"> $(a).log ".repeat(2000)}`)).toHaveLength(16);
});

const HOPS = "ssh $A sudo ssh $B sudo ssh $C sudo ssh $D";

test("each remote command of nested ssh calls is read once", () => {
  const remotes = newRemoteReads();
  const words = `${HOPS} wc f`.split(" ");
  expect(sshStdinUse(words, 0, remotes)).toEqual({
    reaches: true,
    runs: undefined,
  });
  expect(remotes.known.size).toBe(8);
});

test("the characters read for all readings of a command are limited", () => {
  const words = `${HOPS} wc ${"x".repeat(30_000)}`.split(" ");
  const remotes = allowOneRead(newRemoteReads(), words);
  const { left } = remotes;
  // Past the limit the signal is set, as for a command that is a variable.
  expect(sshStdinUse(words, 0, remotes).runs).toBe(true);
  expect(remotes.left).toBeGreaterThanOrEqual(0);
  const read = [...remotes.known.keys()].join("").length;
  expect(read).toBeGreaterThan(30_000);
  expect(read).toBeLessThanOrEqual(left + 2 * remotes.known.size);
});

/** Whether the far side runs the stdin of `command`, and how much was read. */
function useOf(command: string): [boolean, number] {
  const remotes = newRemoteReads();
  const [call] = [...sshCalls(directorySegments(command)).values()];
  return [callStdin(call, "", "|", remotes).executes, remotes.known.size];
}

test("no remote command is read when an ssh has many readings", () => {
  const targets = (count: number): string => " > o$(x) a".repeat(count);
  expect(useOf(`ssh h wc${targets(1)}`)).toEqual([false, 2]);
  expect(useOf(`ssh h wc${targets(4)}`)).toEqual([true, 0]);
  expect(useOf(`${HOPS} wc${targets(4)}`)).toEqual([true, 0]);
  expect(useOf(`ssh -n h wc${targets(4)}`)).toEqual([false, 0]);
});

test("one read of each ssh is always allowed", () => {
  const remotes = newRemoteReads();
  remotes.left = 0;
  const words = ["ssh", "h", "x".repeat(1000)];
  for (const host of ["h", "h2", "h3"]) {
    const call = ["ssh", host, `${words[2]}${host}`];
    allowOneRead(remotes, call);
    expect(sshStdinUse(call, 0, remotes).runs).toBeUndefined();
  }
});
