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
  expect(calls.map(({ tokens }) => tokens.join(" "))).toEqual(expected);
});

test.each(["ssh $(a) ", "ssh $(a) <p ", "ssh $(ssh ", "ssh h;", "x $(ssh) "])(
  "each word of %p repeated is in one call at most",
  (unit) => {
    const segments = directorySegments(unit.repeat(2000));
    const words = (parts: Iterable<{ tokens: readonly string[] }>): number =>
      [...parts].reduce((sum, { tokens }) => sum + tokens.length, 0);
    expect(words(sshCalls(segments).values())).toBeLessThanOrEqual(
      words(segments),
    );
  },
);
