import { describe, expect, test } from "bun:test";
import { interpreterFamily } from "../src/modules/analysis/walk/executable-family.ts";
import { executedScripts } from "../src/modules/analysis/walk/interpreter-script-target.ts";

function run(line: string): string[] {
  const tokens = line.split(" ");
  return executedScripts(tokens, 0, interpreterFamily(tokens[0] ?? ""));
}

describe("executedScripts", () => {
  test.each([
    ["bash -o pipefail x.sh", ["x.sh"]],
    ["bash -eo pipefail x.sh", ["x.sh"]],
    ["bash +o history x.sh", ["x.sh"]],
    ["bash -e x.sh", ["x.sh"]],
    ["bash -x x.sh", ["x.sh"]],
    ["bash -r x.sh", ["x.sh"]],
    ["bash -p x.sh", ["x.sh"]],
    ["bash -ex x.sh", ["x.sh"]],
    ["bash --norc x.sh", ["x.sh"]],
    ["bash --login x.sh", ["x.sh"]],
    ["bash --posix x.sh", ["x.sh"]],
    ["bash --noprofile x.sh", ["x.sh"]],
    ["bash --rcfile rc x.sh", ["x.sh"]],
    ["sh -c echo", []],
    ["bash -s", []],
    ["bash -c echo", []],
    ["bash -euc echo", []],
    ["node --title x y.js", ["y.js"]],
    ["node -r ./pre.js y.js", ["./pre.js", "y.js"]],
    ["node --require=./pre.js y.js", ["./pre.js", "y.js"]],
    ["node --import ../reg.mjs y.js", ["../reg.mjs", "y.js"]],
    ["node -r ts-node/register y.js", ["y.js"]],
    ["node -r $HOME/p.js y.js", ["y.js"]],
    ["node --test a.test.js b.test.js", ["a.test.js", "b.test.js"]],
    ["node --test", []],
    ["node -e 1", []],
    ["python -c 1", []],
    ["python -W ignore x.py", ["x.py"]],
    ["python3.12 -W ignore x.py", ["x.py"]],
    ["bun --preload ./p.ts run x.ts", ["./p.ts", "x.ts"]],
    ["deno run --preload ./p.ts x.ts", ["./p.ts", "x.ts"]],
  ])("%s", (line, expected) => {
    expect(run(line)).toEqual(expected);
  });
});
