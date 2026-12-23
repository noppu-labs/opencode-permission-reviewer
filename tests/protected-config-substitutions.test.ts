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

describe("a `/` inside a substitution at the start of a word is not part of the word's path", () => {
  test.each([
    `for p in @a/cli b; do w=$(curl -fsSL "https://h/point/last-week/$p" | python3 -c 'import json,sys;print(json.load(sys.stdin)["downloads"])'); echo "$p $w"; done`,
    `V=$(node -p "require('./package.json').version"); echo "v$V"`,
    "kill $(cat tmp/server.pid)",
    "kill `cat tmp/server.pid`",
    "git diff $(git merge-base origin/main HEAD) --stat",
    'T=$(mktemp -d /tmp/x.XXXX) && cp a "$T/"',
    "sed -i s/a/b/ $(grep -rl foo src/lib)",
    'mytool "$(mytool a/b $(mytool c/d))"',
    "mytool $(mytool a/b)/dist/x.js",
    'mytool "$(cd "$(dirname "$0")/.." && pwd)"',
    // The path comes only from the substitution, so the text does not show it.
    "echo x > $(cat a/p)",
    "rm $(find / -name 'opencode.json')",
    "echo x > $(cat a/p).md",
    'cp a "$(basename src/a.ts .ts).test.ts"',
    "echo x > logs-$(date +%Y/%m).txt",
    "echo x > $(date +%Y/%m)-notes.md",
  ])("%s", (command) => expect(asks(command)).toBe(false));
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

  test.each([
    "echo x > $(cd ~; echo .c?nfig/opencode/a)",
    "echo x > $(cd ~/work; echo ../.c?nfig/opencode/a)",
    "echo x > $(cd ~/; echo ./.c?nfig/opencode/a)",
    "echo x > `cd ~/; echo .c?nfig/opencode/a`",
    "echo x > $(mytool a/b $(cd ~; echo .c?nfig/opencode))/a",
    "x=$(cd ~/ && echo y > .c?nfig/opencode/a)",
    "x=$(cd ~/ && rm AGENTS.md)",
    "x=$(cd ~/; mytool --out=AGENTS.md)",
    "x=$(pushd ~/; mytool ./AGENTS.m?)",
    // A shell runs this as a subshell when it is no arithmetic.
    'x="$((cd ~/; rm AGENTS.md))"',
    'x="$(mytool a/b "$((cd ~; rm AGENTS.md))")"',
    'x="$(cd ../..; rm AGENTS.md)"',
    "rm $(find ~/ -path '*opencode/opencode.json')",
    "cp a $(ls -d ~/.c*/opencode)/opencode.json",
    "echo x > $(echo ~/)/.c?nfig/opencode/a",
    "echo x > $(cat a/b)/opencode/tui.json",
  ])("%s", (command) => expect(asks(command)).toBe(true));

  // An empty part and `.` name nothing.
  test.each([
    'touch "$(dirname ~/x)//AGENTS.md"',
    'touch "$(dirname ~/x)/./AGENTS.md"',
    'touch "$(dirname ~/x)//.//./AGENTS.md"',
    "touch `dirname ~/x`//AGENTS.md",
    "touch $(dirname ~/x)/.c?nfig/./opencode/AGENTS.md",
    "touch $(dirname ~/x)//.c?nfig//opencode/a",
    "touch $(dirname ~/x)/y/..//AGENTS.md",
    "echo x > $(cd ~; echo .c?nfig//opencode/a)",
    "echo x > $(cd ~; echo .c?nfig/./opencode/a)",
    "echo x > $(cd ~; echo y/../.c?nfig/opencode/a)",
    "x=$(cd ~/; mytool .//AGENTS.md)",
  ])("%s", (command) => expect(asks(command)).toBe(true));

  // The path goes on after the end of the substitution.
  test.each([
    "echo x > $(echo ~/)AGENTS.md",
    'echo x > "$(echo ~/)AGENTS.md"',
    'echo x > "$(echo ~/)"AGENTS.md',
    "echo x > `echo ~/`AGENTS.md",
    'echo x > "$(echo ~/AGENTS).md"',
    "echo x > $(echo $HOME/AGENTS).md",
    `echo x > $(echo ${homedir()}/AGENTS).md`,
    "echo x > $(echo ../../AGENTS).md",
    "echo x > $(echo ~/.config/open)code/agents/a.md",
    "echo x > $(echo ~/.c?nfig/o)pencode/a",
    "echo x > $(echo ~/.conf)ig/opencode/a",
    "echo x > $(printf %s ~//)AGENTS.md",
    "echo x > $(printf '%s' ~/./AG)ENTS.md",
    "echo x > $(echo ~/x/../)AGENTS.md",
    "echo x > $(echo $(echo ~/))AGENTS.md",
    "echo x > $(echo $(echo ~/)AG)ENTS.md",
    "echo x > $(echo $(echo $(echo ~/)A)G)ENTS.md",
    "echo x > $(echo ~)$(echo /AGENTS.md)",
    "echo x > $(echo ~/)$(echo AGENTS.md)",
    "echo x > ~/$(echo .config/open)code/a",
  ])("%s", (command) => expect(asks(command)).toBe(true));
});
