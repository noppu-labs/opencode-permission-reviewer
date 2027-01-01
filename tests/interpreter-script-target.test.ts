import { describe, expect, test } from "bun:test";
import { interpreterFamily } from "../src/modules/analysis/walk/executable-family.ts";
import { executedScripts } from "../src/modules/analysis/walk/interpreter-script-target.ts";
import type { ExecutedScript } from "../src/modules/analysis/walk/interpreter-short-options.ts";

function scripts(tokens: string[]): ExecutedScript[] {
  return executedScripts(tokens, 0, interpreterFamily(tokens[0] ?? ""));
}

function run(line: string): string[] {
  const tokens = line.split(" ");
  return scripts(tokens).map(({ path }) => path);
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
    ["bash -oe pipefail x.sh", ["x.sh"]],
    ["bash -oo pipefail errexit x.sh", ["x.sh"]],
    ["bash -euo pipefail x.sh", ["x.sh"]],
    ["bash -eO extglob x.sh", ["x.sh"]],
    ["bash +O extglob x.sh", ["x.sh"]],
    ["bash --init-file rc x.sh", ["x.sh"]],
    ["bash --help x.sh", []],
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
    ["node --test a[1].test.js b.test.js", ["b.test.js"]],
    ["node --test @(b).test.js", []],
    ["node --test *.test.js", []],
    [
      "node --test-global-setup ./setup.mjs --test ./a.test.js",
      ["./setup.mjs", "./a.test.js"],
    ],
    ["node -r ./*.js y.js", ["y.js"]],
    ["node -r ./a[1].js y.js", ["y.js"]],
    ["node -r ./{a,b}.js y.js", ["y.js"]],
    ["tsx -r ./pre.ts y.ts", ["./pre.ts", "y.ts"]],
    ["bun -r ./p.ts run x.ts", ["./p.ts", "x.ts"]],
    ["node -e 1", []],
    ["python -c 1", []],
    ["python -W ignore x.py", ["x.py"]],
    ["python3.12 -W ignore x.py", ["x.py"]],
    ["bun --preload ./p.ts run x.ts", ["./p.ts", "x.ts"]],
    ["deno run --preload ./p.ts x.ts", ["./p.ts", "x.ts"]],
    ["bun --preload ./p.ts --cwd sub x.ts", []],
    ["bun -r ./p.ts --config=b.toml run x.ts", []],
    ["node -r ./pre.js --help", ["./pre.js"]],
    ["node --test a.test.js --help", ["a.test.js"]],
    ["node -r ./pre.js -e 1", ["./pre.js"]],
    ["tsx --test a.test.ts b.test.ts", ["a.test.ts", "b.test.ts"]],
    ["node -X y.js", []],
    ["node -I y.js", []],
    ["node --loader ./pre.js y.js", ["./pre.js", "y.js"]],
    ["bun --require ./p.ts run x.ts", ["./p.ts", "x.ts"]],
    ["python3 -I x.py 14:25", ["x.py"]],
    ["python3 -I dir/x.py", ["dir/x.py"]],
    ["python3 -s x.py", ["x.py"]],
    ["python3 -IB x.py", ["x.py"]],
    ["python3 -Es x.py", ["x.py"]],
    ["python3 -W ignore x.py", ["x.py"]],
    ["python3 -uW ignore x.py", ["x.py"]],
    ["python3 -Wignore x.py", ["x.py"]],
    ["python3 -IX dev x.py", ["x.py"]],
    ["python3 -I -- x.py", ["x.py"]],
    ["python3 --check-hash-based-pycs always x.py", ["x.py"]],
    ["python3 --help=1 x.py", ["x.py"]],
    ["python3 -Ic code x.py", []],
    ["python3 -Im json.tool", []],
    ["python3 -Im json.tool in.json", []],
    ["python3 -mjson.tool", []],
    ["python3 -hx x.py", ["x.py"]],
    ["python3 -V x.py", []],
    ["python3 -I - x.py", []],
    ["python3.12 -I x.py", ["x.py"]],
    ["pypy3 -I x.py", ["x.py"]],
    ["perl -I lib x.pl", ["x.pl"]],
    ["perl -Ilib x.pl", ["x.pl"]],
    ["perl -wI lib x.pl", ["x.pl"]],
    ["perl -Mstrict x.pl", ["x.pl"]],
    ["perl -M strict x.pl", ["x.pl"]],
    ["perl -mstrict x.pl", ["x.pl"]],
    ["perl -W x.pl", ["x.pl"]],
    ["perl -X x.pl", ["x.pl"]],
    ["perl -s x.pl", ["x.pl"]],
    ["perl -p x.pl", ["x.pl"]],
    ["perl -c x.pl", ["x.pl"]],
    ["perl -i.bak x.pl", ["x.pl"]],
    ["perl -d:Trace x.pl", ["x.pl"]],
    ["perl -0777 x.pl", ["x.pl"]],
    ["perl -ne code x.pl", []],
    ["perl -lane code", []],
    ["perl -E code", []],
    ["perl -v x.pl", ["x.pl"]],
    ["ruby -I lib x.rb", ["x.rb"]],
    ["ruby -W x.rb", ["x.rb"]],
    ["ruby -W2 x.rb", ["x.rb"]],
    ["ruby -s x.rb", ["x.rb"]],
    ["ruby -E utf-8 x.rb", ["x.rb"]],
    ["ruby -r json x.rb", ["x.rb"]],
    ["ruby -rjson x.rb", ["x.rb"]],
    ["ruby -wr json x.rb", ["x.rb"]],
    ["ruby -C sub x.rb", ["sub/x.rb"]],
    ["ruby -Csub x.rb", ["sub/x.rb"]],
    ["ruby -X sub x.rb", ["sub/x.rb"]],
    ["ruby -C a -C b x.rb", ["a/b/x.rb"]],
    ["ruby -C a -C /b x.rb", ["/b/x.rb"]],
    ["ruby -C sub /abs/x.rb", ["/abs/x.rb"]],
    ["ruby -C ../o x.rb", ["../o/x.rb"]],
    ["ruby -C $D x.rb", ["$D/x.rb"]],
    ["ruby -r json -C sub x.rb", ["sub/x.rb"]],
    ["ruby -r json -e code", []],
    ["ruby --encoding utf-8 x.rb", ["x.rb"]],
    ["ruby --disable gems x.rb", ["x.rb"]],
    ["ruby --help x.rb", []],
    ["ruby --copyright x.rb", ["x.rb"]],
    ["ruby -ne code x.rb", []],
    ["ruby -v x.rb", ["x.rb"]],
    ["ruby -h x.rb", ["x.rb"]],
    // An option value that would end the options or take the next word if its letter were not known.
    ["perl -CI x.pl", ["x.pl"]],
    ["perl -Fe x.pl", ["x.pl"]],
    ["perl -ie x.pl", ["x.pl"]],
    ["perl -xe x.pl", ["x.pl"]],
    ["perl -Dm x.pl", ["x.pl"]],
    ["perl -mre x.pl", ["x.pl"]],
    ["ruby -W:no-experimental x.rb", ["x.rb"]],
    ["ruby -ie x.rb", ["x.rb"]],
    ["ruby -Fe x.rb", ["x.rb"]],
    ["ruby -Ke x.rb", ["x.rb"]],
    ["ruby --enable jit x.rb", ["x.rb"]],
    ["ruby --external-encoding utf-8 x.rb", ["x.rb"]],
    ["ruby --internal-encoding utf-8 x.rb", ["x.rb"]],
  ])("%s", (line, expected) => {
    expect(run(line)).toEqual(expected);
  });
});

describe("the folder ruby changes to", () => {
  test.each([
    ["$D"],
    ["{a,b}"],
    ["~/d"],
    ["~other/d"],
    ["`pwd`"],
    ["d*"],
    ["d?"],
    ["d[ab]"],
    ["/srv/$D"],
  ])("%s is changed by the shell, so the script is not known", (folder) => {
    for (const option of ["-C", "-X"])
      expect(
        scripts(["ruby", option, folder, "-r", "json", "x.rb", "arg"]),
      ).toEqual([{ path: `${folder}/x.rb`, unresolved: true }]);
  });

  test("a later folder is named from an earlier one", () => {
    expect(scripts(["ruby", "-C", "$D", "-C", "sub", "x.rb"])).toEqual([
      { path: "$D/sub/x.rb", unresolved: true },
    ]);
    expect(scripts(["ruby", "-C", "sub", "-C", "~/d", "x.rb"])).toEqual([
      { path: "sub/~/d/x.rb", unresolved: true },
    ]);
  });

  test("an absolute script or a later absolute folder does not depend on it", () => {
    expect(scripts(["ruby", "-C", "$D", "/abs/x.rb"])).toEqual([
      { path: "/abs/x.rb", unresolved: false },
    ]);
    expect(scripts(["ruby", "-C", "$D", "-C", "/b", "x.rb"])).toEqual([
      { path: "/b/x.rb", unresolved: false },
    ]);
  });

  test("a plain folder is known", () => {
    expect(scripts(["ruby", "-C", "a-b_c.d", "x.rb"])).toEqual([
      { path: "a-b_c.d/x.rb", unresolved: false },
    ]);
  });
});
