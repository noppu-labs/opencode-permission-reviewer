import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";
import { touchesProtectedConfig } from "../src/modules/review/services/protected-config.ts";
import { request } from "./helpers.ts";

const GLOBAL = join(
  homedir(),
  ".config",
  "opencode",
  "permission-reviewer.jsonc",
);

describe("touchesProtectedConfig", () => {
  test("an edit whose filepath is the global config path is protected", () => {
    const pending = request({
      permission: "edit",
      patterns: ["src/x.ts"],
      metadata: { filepath: GLOBAL },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test("a leading ~ expands to the home directory", () => {
    const pending = request({
      permission: "edit",
      patterns: ["~/.config/opencode/permission-reviewer.jsonc"],
      metadata: {},
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test("a bash redirect into the config is protected", () => {
    const command = "echo '{}' > ~/.config/opencode/permission-reviewer.jsonc";
    const pending = request({
      permission: "bash",
      patterns: [command],
      metadata: { command },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test("a sed -i naming the file in a different case is protected", () => {
    const command =
      "sed -i '' s/x/y/ ~/.config/opencode/PERMISSION-REVIEWER.jsonc";
    const pending = request({
      permission: "bash",
      patterns: [command],
      metadata: { command },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test.each([
    ["filepath", { filepath: GLOBAL }],
    ["filePath", { filePath: GLOBAL }],
    ["path", { path: GLOBAL }],
    ["filename", { filename: GLOBAL }],
    ["movePath", { movePath: GLOBAL }],
    [
      "files[].filePath",
      { files: [{ filePath: "a.ts" }, { filePath: GLOBAL }] },
    ],
    ["files[].file", { files: [{ file: GLOBAL }] }],
    ["files[].movePath", { files: [{ filePath: "a.ts", movePath: GLOBAL }] }],
    ["files[].path", { files: [{ path: GLOBAL }] }],
  ])("a path in metadata.%s is protected", (_key, metadata) => {
    const pending = request({
      permission: "edit",
      patterns: [],
      metadata,
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test("a broad spelling in a path key is protected", () => {
    const pending = request({
      permission: "edit",
      patterns: [],
      metadata: { files: [{ filePath: "~/.config/opencode/*.jsonc" }] },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test("the command in metadata is checked", () => {
    const pending = request({
      permission: "bash",
      patterns: [],
      metadata: { command: "mv ~/.config/opencode /tmp/x" },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  const indirect = "f=$(ls *.jsonc); sed -i '' 's/true/false/' \"$f\"";
  test.each([
    ["workdir", { command: indirect, workdir: join(GLOBAL, "..") }],
    [
      "toolInput.workdir",
      {
        command: indirect,
        toolInput: { command: indirect, workdir: "~/.config/opencode" },
      },
    ],
  ])(
    "a bash command run in the config directory through metadata.%s is protected",
    (_key, metadata) => {
      const pending = request({
        permission: "bash",
        patterns: [indirect],
        metadata,
        always: [],
      });
      expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
    },
  );

  test.each([
    ["toolInput.filePath", { toolInput: { filePath: GLOBAL } }],
    ["toolInput.path", { toolInput: { path: GLOBAL } }],
  ])("a path in metadata.%s is protected", (_key, metadata) => {
    const pending = request({
      permission: "edit",
      patterns: [],
      metadata,
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test("a bash command run in an unrelated workdir is not protected", () => {
    const pending = request({
      permission: "bash",
      patterns: [indirect],
      metadata: { command: indirect, toolInput: { workdir: "/srv/project" } },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(false);
  });

  test.each([
    "+import cfg from './vite.config'",
    "+// see ~/.config for settings",
    "+const p = process.env.XDG_CONFIG_HOME",
    "+export * from './reviewer.js'",
    `+const f = "${GLOBAL}"`,
  ])("an edit whose diff only mentions %s is not protected", (line) => {
    const pending = request({
      permission: "edit",
      patterns: ["src/app.ts"],
      metadata: {
        filepath: "src/app.ts",
        diff: `--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1,2 @@\n ok\n${line}\n`,
        files: [
          { filePath: "src/app.ts", before: "", after: line, diff: line },
        ],
      },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(false);
  });

  test("the content and description of a request are not scanned", () => {
    const edit = request({
      permission: "write",
      patterns: ["notes.md"],
      metadata: {
        filepath: "notes.md",
        content: `edit ${GLOBAL} later`,
        description: "see ~/.config/opencode",
      },
      always: [],
    });
    expect(touchesProtectedConfig(edit, GLOBAL)).toBe(false);
    const command = "echo hi";
    const bash = request({
      permission: "bash",
      patterns: [command],
      metadata: { command, description: "check ~/.config/opencode settings" },
      always: [],
    });
    expect(touchesProtectedConfig(bash, GLOBAL)).toBe(false);
  });

  test("the always patterns are checked", () => {
    const pending = request({
      permission: "edit",
      patterns: [],
      metadata: {},
      always: [GLOBAL],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test.each(["read", "glob", "grep", "list"])(
    "a %s of the file is not protected",
    (permission) => {
      const pending = request({
        permission,
        patterns: [GLOBAL],
        metadata: { filepath: GLOBAL },
        always: [GLOBAL],
      });
      expect(touchesProtectedConfig(pending, GLOBAL)).toBe(false);
    },
  );

  test("an edit of an unrelated file is not protected", () => {
    const pending = request({
      permission: "edit",
      patterns: ["src/x.ts"],
      metadata: { filepath: "src/x.ts" },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(false);
  });

  const bash = (command: string): ReturnType<typeof request> =>
    request({
      permission: "bash",
      patterns: [command],
      metadata: { command },
      always: [],
    });

  test.each([
    "sed -i '' s/true/false/ ~/.config/opencode/permission-reviewer.js*",
    "sed -i '' s/true/false/ ~/.config/opencode/permission-rev*.jsonc",
    "sed -i '' s/true/false/ ~/.config/opencode/permission-reviewer.{jsonc,bak}",
    "sed -i '' s/true/false/ ~/.config/opencode/permission-reviewer.js''onc",
    "sed -i '' s/true/false/ ~/.config/opencode/permission-reviewer.\\jsonc",
    "p=permission; sed -i '' s/true/false/ ~/.config/opencode/$p-reviewer.jsonc",
    "cd ~/.config/opencode && sed -i '' s/true/false/ *reviewer*",
    "cd $HOME/.config/opencode && sed -i '' s/true/false/ *reviewer*",
    `cd "$\{HOME}/.config/opencode" && touch x`,
    "mv ~/.config/opencode ~/x",
    "cd ~/.config && mv opencode x",
    "cd ~/.config; sed -i '' s/true/false/ op*/perm*",
    "sed -i '' s/true/false/ ~/.config/{opencode,x}/permission-reviewer.jsonc",
    "sed -i '' s/true/false/ ~/.config/$d/permission-reviewer.jsonc",
    "sed -i '' s/true/false/ ~/.config/*/permission-reviewer.jsonc",
    "sed -i '' s/true/false/ $XDG_CONFIG_HOME/opencode/permission-reviewer.jsonc",
    `cd $\{XDG_CONFIG_HOME}/o* && sed -i '' s/true/false/ *.jsonc`,
    "mv /Users/someone/.config/opencode /tmp/x",
    "mv ~/.CONFIG/OpenCode /tmp/x",
  ])("a bash evasion is routed to the user: %s", (command) => {
    expect(touchesProtectedConfig(bash(command), GLOBAL)).toBe(true);
  });

  test("the directory of a non-default protected path is matched in any form", () => {
    const protectedPath = "/srv/custom-conf/settings.jsonc";
    expect(
      touchesProtectedConfig(
        bash("sed -i '' s/true/false/ /srv/custom-conf/set*"),
        protectedPath,
      ),
    ).toBe(true);
    expect(
      touchesProtectedConfig(bash("mv /srv/CUSTOM-conf /tmp/x"), protectedPath),
    ).toBe(true);
  });

  test("an edit using an evasion form is routed to the user", () => {
    const pending = request({
      permission: "edit",
      patterns: ["~/.config/opencode/*.jsonc"],
      metadata: {},
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test.each([
    "ls ~/.config/git",
    "cat ~/.configure-notes",
    "cat ~/.config/git/config",
    "cd ~/PycharmProjects/opencode-permission-reviewer && ls *.ts",
    "cd /Users/someone/opencode-permission-reviewer && sed -i '' s/a/b/ src/*reviewer*.ts",
    "git -C ~/PycharmProjects/opencode-permission-reviewer status",
  ])("an unrelated bash command is not routed: %s", (command) => {
    expect(touchesProtectedConfig(bash(command), GLOBAL)).toBe(false);
  });

  test("an edit inside the plugin's own repository is not routed", () => {
    const pending = request({
      permission: "edit",
      patterns: [],
      metadata: {
        filepath:
          "/Users/someone/PycharmProjects/opencode-permission-reviewer/src/x.ts",
      },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(false);
  });

  describe("symlinked paths", () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "protected-config-"));
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    test("the real path behind a symlinked protected path is protected", () => {
      const real = join(dir, "real");
      mkdirSync(real);
      const target = join(real, "settings.jsonc");
      writeFileSync(target, "{}");
      const link = join(dir, "link.jsonc");
      symlinkSync(target, link);
      const pending = request({
        permission: "edit",
        patterns: [],
        metadata: { filepath: realpathSync(target) },
        always: [],
      });
      expect(touchesProtectedConfig(pending, link)).toBe(true);
    });

    test("an edit of a symlink created earlier that points at the protected file is protected", () => {
      const real = join(dir, "real");
      mkdirSync(real);
      const target = join(real, "settings.jsonc");
      writeFileSync(target, "{}");
      const link = join(dir, "x");
      symlinkSync(target, link);
      const pending = request({
        permission: "edit",
        patterns: [],
        metadata: { filepath: link },
        always: [],
      });
      expect(touchesProtectedConfig(pending, target)).toBe(true);
    });

    test("a bash command naming a symlink to the protected file is routed", () => {
      const real = join(dir, "real");
      mkdirSync(real);
      const target = join(real, "settings.jsonc");
      writeFileSync(target, "{}");
      const link = join(dir, "x");
      symlinkSync(target, link);
      expect(touchesProtectedConfig(bash(`echo hi > ${link}`), target)).toBe(
        true,
      );
    });

    test("an edit of an unrelated existing file is not protected", () => {
      const real = join(dir, "real");
      mkdirSync(real);
      const target = join(real, "settings.jsonc");
      writeFileSync(target, "{}");
      const other = join(dir, "other.txt");
      writeFileSync(other, "x");
      const pending = request({
        permission: "edit",
        patterns: [],
        metadata: { filepath: other },
        always: [],
      });
      expect(touchesProtectedConfig(pending, target)).toBe(false);
    });

    test("a protected path that does not exist still matches by its resolved path", () => {
      const missing = join(dir, "absent.jsonc");
      const pending = request({
        permission: "edit",
        patterns: [],
        metadata: { filepath: missing },
        always: [],
      });
      expect(touchesProtectedConfig(pending, missing)).toBe(true);
    });
  });
});

const bashRequest = (command: string): ReturnType<typeof request> =>
  request({
    permission: "bash",
    patterns: [command],
    metadata: { command },
    always: [],
  });

describe("shell patterns, against the real-home GLOBAL", () => {
  test.each([
    "echo {} > ~/.c*/opencode/perm*",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "d=.conf; d=${d}ig; echo x > ~/$d/opencode/opencode.json",
    "echo x > $HOME/.confi?/opencode/a",
    "echo x > ~/$(echo .config)/opencode/a",
    "echo x > ~/{.confi?/opencode,x}/a",
    "echo x > ~/.c[[:alpha:]]nfig/opencode/a",
    "echo x > ~/.c[!]x]nfig/opencode/a",
    "echo x > ~/(.confi?|x)/opencode/a",
    "shopt -s extglob; echo x > ~/.c+(o)nfig/opencode/a",
    'echo x > ~/"a b"/../.c?nfig/opencode/a',
    "echo x > ~/a\\ b/../.c?nfig/opencode/a",
    "docker run -v ~/.c*/opencode:/x img",
    "echo x > $PWD/../.c*/opencode/a",
  ])("%s is routed", (command) => {
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(true);
  });

  test.each([
    "cp x ~/.config/opencode/plugins/",
    "echo x > ~/.CONFIG/OpenCode/a",
    "echo x > ~/.config/../.config/opencode/a",
    "cp ~/.config/opencode/opencode.json /tmp/x",
  ])("%s stays routed", (command) => {
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(true);
  });

  test.each([
    "echo x > ~/.cache/foo",
    "echo x > ~/notes/$d/x.txt",
    "ls ~/.c*",
    "ls src/(a|b).ts",
    "go test ./... -run 'Test(A|B)'",
    'ls "$HOME/Library/Application Support/Code"',
    "docker run -v $PWD:/w img",
  ])("%s is not routed", (command) => {
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(false);
  });

  test("a padded command over the word cap is routed", () => {
    const command = `${Array(2500).fill("a/b").join(" ")} ; echo hi`;
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(true);
  });

  test("many relative arguments with `..` steps are not routed", () => {
    const command = `git add ${Array(70).fill("../../pkg/src/a.ts").join(" ")}`;
    expect(
      touchesProtectedConfig(bashRequest(command), GLOBAL, ["/srv/p/q"]),
    ).toBe(false);
  });

  test("one path word with more than 64 `..` steps is routed", () => {
    const command = `echo x > /tmp${"/a/..".repeat(65)}/b`;
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(true);
  });

  test("a config path at the end of a command just under the cap is routed", () => {
    const command = `${Array(1990).fill("a/b").join(" ")} ~/.c*/opencode/x`;
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(true);
  });

  test("a command just under the cap with no config path is not routed", () => {
    const command = Array(1990).fill("a/b").join(" ");
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(false);
  });

  test("a command is not read as one path", () => {
    const command = `$s -c 'echo A/"$"{/../.cu,x}rc'`;
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(false);
  });

  test("the same command in patterns, always and command is not routed", () => {
    const command = Array(1500).fill("a/b").join(" ");
    const pending = request({
      permission: "bash",
      patterns: [command],
      always: [command],
      metadata: { command },
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(false);
  });
});

describe("substitutions and leading variables, against the real-home GLOBAL", () => {
  test.each([
    "cp x $(echo ~/.c?nfig/opencode/opencode.json)",
    "cp x $(ls -d ~/.c?nfig/opencode)/opencode.json",
    ": $(echo x > ~/.c?nfig/opencode/a)",
    ": `echo x > ~/.c?nfig/opencode/a`",
    'tee "$(printf %s ~/.c?nfig/opencode/opencode.json)" < x',
    ": $(: $(: $(echo hi > ~/.c?nfig/opencode/a)))",
  ])("a path inside a substitution is routed: %s", (command) => {
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(true);
  });

  test("substitutions nested deeper than three levels are routed", () => {
    expect(
      touchesProtectedConfig(bashRequest(": $(: $(: $(mytool hi)))"), GLOBAL),
    ).toBe(false);
    expect(
      touchesProtectedConfig(
        bashRequest(": $(: $(: $(: $(mytool hi))))"),
        GLOBAL,
      ),
    ).toBe(true);
  });

  test.each([
    "h=$HOME; echo x > $h/.c*/opencode/opencode.json",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "echo x > ${HOME%/}/.c*/opencode/opencode.json",
    "echo x > `echo ~`/.c*/opencode/opencode.json",
    "echo x > $(echo ~)/.c*/opencode/opencode.json",
    "tee {/tmp/a,~/.c?nfig/opencode/opencode.json} < x",
    "echo x > ~someuser/.c*/opencode/opencode.json",
  ])(
    "a word led by a variable, substitution, brace group or ~name is routed: %s",
    (command) => {
      expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(true);
    },
  );

  test.each([
    "echo x > $d/notes.txt",
    "cp $SRC/a.txt $DEST/b.txt",
    "echo x > `pwd`/out.txt",
    "cat $(git rev-parse --show-toplevel)/README.md",
  ])(
    "a leading variable with an unrelated rest is not routed: %s",
    (command) => {
      expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(false);
    },
  );
});

describe("backslash-continued lines, against the real-home GLOBAL", () => {
  test.each([
    ["a pattern", "echo x > ~/.c?nf\\\nig/opencode/a"],
    ["a literal path", "echo x > ~/.conf\\\nig/opencode/opencode.json"],
    ["a CRLF line end", "echo x > ~/.c?nf\\\r\nig/opencode/a"],
  ])("%s split over two lines is routed", (_name, command) => {
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(true);
  });

  test("a path after a comment ending in a backslash is routed", () => {
    const command = "# note\\\n~/.c?nfig/opencode/plugins/x.sh";
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(true);
  });
});

describe("very long input", () => {
  test("many unclosed substitutions are read quickly", () => {
    const started = performance.now();
    touchesProtectedConfig(bashRequest("$( ".repeat(40000)), GLOBAL);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("a string over 131072 characters is routed", () => {
    const command = `echo ${"a".repeat(131072)}`;
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(true);
  });

  test("a substitution holding tens of thousands of path words is routed", () => {
    const command = `$(${"/ ".repeat(65000)})`;
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(true);
  });

  test("a command just under 4096 characters is not routed for its length", () => {
    const command = `echo ${"a".repeat(4085)}`;
    expect(
      touchesProtectedConfig(bashRequest(command), GLOBAL, ["/srv/project"]),
    ).toBe(false);
  });

  test("a path field too long to resolve on disk is still read as one path", () => {
    const home = homedir().slice(1);
    const relative = `../../${home}/.config/a b/../opencode/${"c d/../".repeat(700)}opencode.json`;
    const absolute = `/${home}/.config/a b/../opencode/${"c d/../".repeat(700)}x.json`;
    for (const filePath of [relative, absolute]) {
      const pending = request({
        permission: "write",
        patterns: [],
        metadata: { filePath },
        always: [],
      });
      expect(filePath.length).toBeGreaterThan(4096);
      expect(touchesProtectedConfig(pending, GLOBAL, ["/srv/p"])).toBe(true);
    }
  });

  test("a word with more than 64 parent steps is routed", () => {
    const steps = (count: number): string =>
      `echo x > /tmp/${"a/../".repeat(count)}x`;
    expect(touchesProtectedConfig(bashRequest(steps(64)), GLOBAL)).toBe(false);
    expect(touchesProtectedConfig(bashRequest(steps(65)), GLOBAL)).toBe(true);
  });
});

describe("symlinks, workdir and XDG, in a temp fixture", () => {
  let root: string;
  let protectedFile: string;
  const savedXdg = process.env.XDG_CONFIG_HOME;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "guard-"));
    mkdirSync(join(root, ".config", "opencode"), { recursive: true });
    mkdirSync(join(root, "work"));
    mkdirSync(join(root, "dots"));
    protectedFile = join(
      root,
      ".config",
      "opencode",
      "permission-reviewer.jsonc",
    );
    symlinkSync(join(root, ".config", "opencode"), join(root, "link"));
    symlinkSync(
      join(root, ".config", "opencode", "new.json"),
      join(root, "l2"),
    );
    symlinkSync(join(root, "work"), join(root, "other"));
    writeFileSync(join(root, "dots", "opencode.json"), "{}");
    symlinkSync(
      join(root, "dots", "opencode.json"),
      join(root, ".config", "opencode", "opencode.json"),
    );
  });

  afterEach(() => {
    if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = savedXdg;
    rmSync(root, { recursive: true, force: true });
  });

  test.each([
    ["through a link to the directory", "link/opencode.json"],
    ["after a link then ..", "link/../opencode/y"],
    ["through a dangling link", "l2"],
    ["through a dotfiles target", "dots/opencode.json"],
  ])("%s is routed", (_name, suffix) => {
    const command = `echo x > ${root}/${suffix}`;
    expect(touchesProtectedConfig(bashRequest(command), protectedFile)).toBe(
      true,
    );
  });

  test.each([
    ["a link to an unrelated directory", "other/a"],
    ["a sibling of the dotfiles target", "dots/other"],
  ])("%s is not routed", (_name, suffix) => {
    const command = `echo x > ${root}/${suffix}`;
    expect(touchesProtectedConfig(bashRequest(command), protectedFile)).toBe(
      false,
    );
  });

  test.each(["read", "glob", "grep", "list"])(
    "a %s of a path through the link is not routed",
    (permission) => {
      const pending = request({
        permission,
        patterns: [],
        metadata: { filepath: `${root}/link/opencode.json` },
        always: [],
      });
      expect(touchesProtectedConfig(pending, protectedFile)).toBe(false);
    },
  );

  test("an edit path with more than 64 `..` steps across blanks is routed", () => {
    mkdirSync(join(root, "x y"));
    const pending = request({
      permission: "edit",
      patterns: [],
      metadata: {
        filepath: `${root}${"/x y/..".repeat(70)}/link/opencode.json`,
      },
      always: [],
    });
    expect(touchesProtectedConfig(pending, protectedFile)).toBe(true);
  });

  test("an edit through the link is routed", () => {
    const pending = request({
      permission: "edit",
      patterns: [],
      metadata: { filepath: `${root}/link/x.ts` },
      always: [],
    });
    expect(touchesProtectedConfig(pending, protectedFile)).toBe(true);
  });

  test("a relative path is resolved against metadata.workdir", () => {
    const command = "echo x > link/opencode.json";
    const pending = request({
      permission: "bash",
      patterns: [command],
      metadata: { command, workdir: root },
      always: [],
    });
    expect(touchesProtectedConfig(pending, protectedFile)).toBe(true);
  });

  test("a relative workdir is resolved against the directories argument", () => {
    const command = "echo x > ../link/opencode.json";
    const pending = request({
      permission: "bash",
      patterns: [command],
      metadata: { command, workdir: "work" },
      always: [],
    });
    expect(touchesProtectedConfig(pending, protectedFile, [root])).toBe(true);
  });

  test("a relative path is resolved against the directories argument", () => {
    expect(
      touchesProtectedConfig(
        bashRequest("echo x > link/opencode.json"),
        protectedFile,
        [root],
      ),
    ).toBe(true);
  });

  test("a chain of nine dangling links into the directory is routed", () => {
    symlinkSync(
      join(root, ".config", "opencode", "new.json"),
      join(root, "c1"),
    );
    for (let i = 2; i <= 9; i++) {
      symlinkSync(join(root, `c${i - 1}`), join(root, `c${i}`));
    }
    expect(
      touchesProtectedConfig(bashRequest(`echo x > ${root}/c9`), protectedFile),
    ).toBe(true);
  });

  test("a dangling link whose target goes up through a linked directory is routed", () => {
    mkdirSync(join(root, ".config", "opencode", "plugins"));
    mkdirSync(join(root, "proj"));
    symlinkSync(
      join(root, ".config", "opencode", "plugins"),
      join(root, "proj", "sub2"),
    );
    symlinkSync("sub2/../x.json", join(root, "proj", "l"));
    expect(
      touchesProtectedConfig(
        bashRequest(`echo x > ${root}/proj/l`),
        protectedFile,
      ),
    ).toBe(true);
  });

  test("a relative word near the length limit is resolved or routed", () => {
    const pad = "./".repeat(Math.floor((4090 - root.length) / 2));
    expect(
      touchesProtectedConfig(
        bashRequest(`echo x > link/${pad}x.json`),
        protectedFile,
        [root],
      ),
    ).toBe(true);
  });

  test("a custom XDG_CONFIG_HOME given as a literal path is routed", () => {
    process.env.XDG_CONFIG_HOME = `${root}/xdg`;
    expect(
      touchesProtectedConfig(
        bashRequest(`echo x > ${root}/xdg/opencode/a`),
        protectedFile,
      ),
    ).toBe(true);
  });
  test("a linked path with a blank holding the protected folder is routed", () => {
    const link = join(root, "my link");
    symlinkSync(join(root, ".config", "opencode"), link);
    const bash = (metadata: Record<string, unknown>): boolean =>
      touchesProtectedConfig(
        request({ permission: "bash", metadata }),
        protectedFile,
        [],
        parseCommand(String(metadata.command)),
      );
    for (const more of [
      { workdir: link },
      { toolInput: { workdir: link } },
      { filepath: link },
    ])
      for (const command of ["mytool", "cat <<'E'\nnote\nE"])
        expect(bash({ command, ...more })).toBe(true);
    mkdirSync(join(root, "a b"));
    expect(bash({ command: "mytool", workdir: join(root, "a b") })).toBe(false);
    const edit = request({ permission: "edit", metadata: { filepath: link } });
    expect(touchesProtectedConfig(edit, protectedFile)).toBe(true);
  });
});
