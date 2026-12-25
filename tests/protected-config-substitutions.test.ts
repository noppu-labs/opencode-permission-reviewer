import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { touchesProtectedConfig } from "../src/modules/review/services/protected-config.ts";
import { request } from "./helpers.ts";

const GLOBAL = join(homedir(), ".config/opencode/permission-reviewer.jsonc");
const PROJECT = join(homedir(), "work/repo");

const asks = (command: string): boolean =>
  touchesProtectedConfig(
    request({
      permission: "bash",
      patterns: [command],
      metadata: { command },
      always: [],
    }),
    GLOBAL,
    [PROJECT],
  );
/** The commands of a list, one a line. A line that starts with `#` says what
 *  those after it have in common. */
const lines = (text: string): string[] =>
  text
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !line.startsWith("#"));

describe("a `/` inside a substitution at the start of a word is not part of the word's path", () => {
  test.each(
    lines(`
    for p in @a/cli b; do w=$(curl -fsSL "https://h/point/last-week/$p" | python3 -c 'import json,sys;print(json.load(sys.stdin)["downloads"])'); echo "$p $w"; done
    V=$(node -p "require('./package.json').version"); echo "v$V"
    kill $(cat tmp/server.pid)
    kill \`cat tmp/server.pid\`
    git diff $(git merge-base origin/main HEAD) --stat
    T=$(mktemp -d /tmp/x.XXXX) && cp a "$T/"
    sed -i s/a/b/ $(grep -rl foo src/lib)
    mytool "$(mytool a/b $(mytool c/d))"
    mytool $(mytool a/b)/dist/x.js
    mytool "$(cd "$(dirname "$0")/.." && pwd)"
    # The path comes only from the substitution, so the text does not show it.
    echo x > $(cat a/p)
    rm $(find / -name 'opencode.json')
    echo x > $(cat a/p).md
    cp a "$(basename src/a.ts .ts).test.ts"
    echo x > logs-$(date +%Y/%m).txt
    echo x > $(date +%Y/%m)-notes.md
  `),
  )("%s", (command) => expect(asks(command)).toBe(false));
});

describe("a config path written out in a substitution goes to the user", () => {
  const paths = [
    "~/.config/opencode/a",
    "$HOME/.config/opencode/a",
    "~/.c?nfig/opencode/a",
    '"$HOME"/.c*/opencode/a',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "${HOME}/.conf*/open*/a",
    "~/.{config,x}/opencode/a",
    "../../.c?nfig/opencode/a",
    `${homedir()}/.c?nfig/opencode/a`,
    "~/AGENTS.md",
  ];
  test.each(paths)("%s", (path) => {
    for (const command of [
      `echo x > $(mytool ${path})`,
      `echo x > "$(mytool ${path})"`,
      `echo x > \`mytool ${path}\``,
      `echo x > $(mytool $(mytool ${path}))`,
      `x=$(mytool a/b; rm ${path})`,
      `x=$(echo y > ${path})`,
      `x="$(mytool a/b | tee ${path})"`,
    ])
      expect([command, asks(command)]).toEqual([command, true]);
  });

  test.each(
    lines(`
    echo x > $(cd ~; echo .c?nfig/opencode/a)
    echo x > $(cd ~/work; echo ../.c?nfig/opencode/a)
    echo x > $(cd ~/; echo ./.c?nfig/opencode/a)
    echo x > \`cd ~/; echo .c?nfig/opencode/a\`
    echo x > $(mytool a/b $(cd ~; echo .c?nfig/opencode))/a
    x=$(cd ~/ && echo y > .c?nfig/opencode/a)
    x=$(cd ~/ && rm AGENTS.md)
    x=$(cd ~/; mytool --out=AGENTS.md)
    x=$(pushd ~/; mytool ./AGENTS.m?)
    # A shell runs this as a subshell when it is no arithmetic.
    x="$((cd ~/; rm AGENTS.md))"
    x="$(mytool a/b "$((cd ~; rm AGENTS.md))")"
    x="$(cd ../..; rm AGENTS.md)"
    rm $(find ~/ -path '*opencode/opencode.json')
    cp a $(ls -d ~/.c*/opencode)/opencode.json
    echo x > $(echo ~/)/.c?nfig/opencode/a
    echo x > $(cat a/b)/opencode/tui.json
  `),
  )("%s", (command) => expect(asks(command)).toBe(true));

  // An empty part and `.` name nothing.
  test.each(
    lines(`
    touch "$(dirname ~/x)//AGENTS.md"
    touch "$(dirname ~/x)/./AGENTS.md"
    touch "$(dirname ~/x)//.//./AGENTS.md"
    touch \`dirname ~/x\`//AGENTS.md
    touch $(dirname ~/x)/.c?nfig/./opencode/AGENTS.md
    touch $(dirname ~/x)//.c?nfig//opencode/a
    touch $(dirname ~/x)/y/..//AGENTS.md
    echo x > $(cd ~; echo .c?nfig//opencode/a)
    echo x > $(cd ~; echo .c?nfig/./opencode/a)
    echo x > $(cd ~; echo y/../.c?nfig/opencode/a)
    x=$(cd ~/; mytool .//AGENTS.md)
  `),
  )("%s", (command) => expect(asks(command)).toBe(true));

  // The path goes on after the end of the substitution.
  test.each(
    lines(`
    echo x > $(echo ~/)AGENTS.md
    echo x > "$(echo ~/)AGENTS.md"
    echo x > "$(echo ~/)"AGENTS.md
    echo x > \`echo ~/\`AGENTS.md
    echo x > "$(echo ~/AGENTS).md"
    echo x > $(echo $HOME/AGENTS).md
    echo x > $(echo ${homedir()}/AGENTS).md
    echo x > $(echo ../../AGENTS).md
    echo x > $(echo ~/.config/open)code/agents/a.md
    echo x > $(echo ~/.c?nfig/o)pencode/a
    echo x > $(echo ~/.conf)ig/opencode/a
    echo x > $(printf %s ~//)AGENTS.md
    echo x > $(printf '%s' ~/./AG)ENTS.md
    echo x > $(echo ~/x/../)AGENTS.md
    echo x > $(echo $(echo ~/))AGENTS.md
    echo x > $(echo $(echo ~/)AG)ENTS.md
    echo x > $(echo $(echo $(echo ~/)A)G)ENTS.md
    echo x > $(echo ~)$(echo /AGENTS.md)
    echo x > $(echo ~/)$(echo AGENTS.md)
    echo x > ~/$(echo .config/open)code/a
  `),
  )("%s", (command) => expect(asks(command)).toBe(true));

  // A `..` step takes back the name before it. The part before a pair, the part
  // after it and the path without it can each be the one that leads there.
  test.each(
    lines(`
    cd ~ && echo x > $(echo .c?nfig/opencode/plugins/../tui.json)
    echo $(cd ~; mytool .c?nfig/opencode/plugins/../tui.json)
    echo $(cd ~ && node gen.js .c?nfig/opencode/plugins/../tui.json)
    x=$(cd ~/.c?nfig; mytool opencode/plugins/../tui.json)
    x=$(cd ~/; mytool docs/../AGENTS.md)
    x=$(cd ~/; mytool a/b/../../AGENTS.md)
    x=$(cd ~/; mytool a/../.c?nfig/opencode/plugins/../tui.json)
    x=$(cd ~/; mytool .c?nfig/a/../opencode/b/.././/c/../tui.json)
    x=$(cd ~/; mytool .c?nfig/a/b/../../opencode/tui.json)
    x=$(cd ~/a; mytool .././../me/.c?nfig/x/../opencode/tui.json)
    echo x > $(cat a/b)/y/../.c?nfig/opencode/plugins/../tui.json
    echo x > $(dirname ~/x)/.c?nfig/a/../opencode//./b/../tui.json
    echo x > $(echo ~/y/../.c?nfig/open)code/plugins/../tui.json
  `),
  )("%s", (command) => expect(asks(command)).toBe(true));

  // The name is cut, and the text before it changes directory.
  test.each(
    lines(`
    cd ~ && echo x > $(cd ~/; echo AGENTS).md
    echo x > $(cd ~/; echo AG)ENTS.md
    echo x > "$(cd ~/; echo AG)ENTS.md"
    echo x > \`cd ~/; echo AG\`ENTS.md
    echo x > $(pushd ~/; echo AG)ENTS.md
    echo x > $(cd ~/.c?nfig/; echo openc)ode/tui.json
    echo x > $(cd ~/; echo ./AG)ENTS.md
    echo x > $(cd ~/; echo a/../AG)ENTS.md
    echo x > $(cd ~/; echo AG)$(echo ENTS.md)
    echo x > $(cd ~/; echo $(echo AG)ENTS).md
    echo x > $(cd ~/; echo $(echo AG)ENTS.md)
    # The directory changes outside of the substitution.
    cd ~ && echo x > $(echo ./AGENTS.md)
    cd ~ && touch \`echo ./AGENTS.md\`
    cd ~; echo x > $(echo ./AG)ENTS.md
    "cd" ~/ && echo x > $(ls -d ./AGENTS.m?)
    (pushd ~; echo x > $(echo .//AGENTS.md))
    # The start of the name is before the outer one.
    cd ~ && touch .c$(echo $(echo ?nfig/opencode/x))
    cd ~ && touch .$(echo $(echo config/opencode/x))
    cd ~/.c?nfig && touch open$(echo $(echo code/x))
    cd ~/.c?nfig && touch open\`echo $(echo code/x)\`
    # The word that changes directory has another sign right beside it.
    echo $(cd>/dev/null ~; mytool AGENTS.md)
    V=$(cd>/dev/null ~/; node gen.js AGENTS.md)
    echo $(pushd>/dev/null ~; mytool AGENTS.md)
    echo $(cd</dev/null ~; mytool AGENTS.md)
    echo $(c=cd; $c ~/; mytool AGENTS.md)
    echo $($(true)cd ~/; mytool AGENTS.md)
    cd>/dev/null ~/ && touch $(echo ./AGENTS.md)
    # A backtick that opens a group ends the word before it.
    echo x > $(echo $(echo ~/AG)ENTS \`true\`).md
    echo x > $(echo \`echo ~/AG\`ENTS \`true\`).md
    echo x > $(printf %s $(echo ~/AG )ENTS \`true\`).md
  `),
  )("%s", (command) => expect(asks(command)).toBe(true));

  // A `)` before the end of the substitution makes its end unclear.
  test.each(
    lines(`
    x=$( (cd ~/x); cd ~/; mytool AGENTS.md )
    echo x > $( (cd ~/x); cd ~/; echo A )GENTS.md
    echo x > $(ls a/b; (cd ~/x); cd ~/; echo ./.con)fig/opencode/tui.json
    x=$(echo a/b ')'; cd ~/; mytool AGENTS.md)
    x=$(case a/b in a/b) cd ~/; mytool AGENTS.md;; esac)
    x=$(ls a/b;(cd ~/x); cd ~/; mytool AGENTS.md)
    x=$(ls a/b; !(cd ~/x); cd ~/; mytool AGENTS.md)
    x=$(ls a/b; if(true)then cd ~/; mytool AGENTS.md; fi)
    x=$(ls a/b; f() { cd ~/; }; f; mytool AGENTS.md)
    x=$(ls a/b; cat <(ls); cd ~/; mytool AGENTS.md)
  `),
  )("%s", (command) => expect(asks(command)).toBe(true));

  test.each(
    lines(`
    x=$(node -p "require('./package.json').version") && cd a && mytool $x
    # The parentheses of a call do not make names elsewhere count.
    cd web && V=$(node -p "require('./package.json').version") && git add AGENTS.md
    cd web && V=$(node -p "require('./package.json').version") && npx prettier --write '*.json'
    cd web && X=$(python3 -c "import json; print(json.load(open('src/a.json'))['v'])") && npm run b -- AGENTS.md
    x="$(cd a/b; echo v1).tgz"
    cp a "$(cd "$(dirname "$0")/.." && pwd)/dist/x.js"
    x=$(cd a/b/../c; mytool d/../e.ts)
    x=$(mytool a/../b/c.md).bak
    x=$(mytool ./AGENTS.md)
    cd a && x=$(mytool ./b.md)
    cd a && x=$(basename a/b.md .md)
    cd a && x=$(mytool src/opencode/b)
    cd a && x=$(mytool code/b)
    cd a && mytool "v$(mytool code/b)"
  `),
  )("%s does not", (command) => expect(asks(command)).toBe(false));
});

test("a long run of blanks takes linear time", () => {
  const command = `cd a; mytool ')' $(mytool b/c); mytool d${" ".repeat(60_000)}e`;
  const started = performance.now();
  expect(asks(command)).toBe(false);
  expect(performance.now() - started).toBeLessThan(1000);
});
