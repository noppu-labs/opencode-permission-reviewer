import { expect, test } from "bun:test";
import { directorySegments } from "../src/modules/analysis/walk/command-segments.ts";
import { sshCalls } from "../src/modules/evidence/ssh/ssh-call.ts";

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
