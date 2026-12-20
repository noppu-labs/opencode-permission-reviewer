import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, win32 } from "node:path";
import {
  expandStart,
  patternReaches,
  physicalPath,
  reachesTarget,
} from "../src/modules/review/services/protected-config-reach.ts";
import {
  joinContinuedLines,
  pathWords,
} from "../src/modules/review/services/shell-path-words.ts";
import { within } from "../src/modules/review/services/shell-pattern-segments.ts";

const DIR = "/h/.config/opencode";

describe("patternReaches", () => {
  test.each([
    "/h/.c*/opencode/perm*",
    "/h/$d/opencode/opencode.json",
    "/h/.conf`x`ig/opencode",
    "/h/{.config,x}/opencode",
    "/h/$(echo .config)/opencode/x",
    "/h/$(echo .config/opencode)/x",
    "/h/{.confi?/opencode,x}/a",
    "/h/.confi?/opencode",
    "/h/.config/opencode/plugins/x.ts",
    "/H/.CONFIG/OpenCode/a",
    "/h/.c[[:alpha:]]nfig/opencode",
    "/h/.c[[=o=]]nfig/opencode",
    "/h/.c[!]x]nfig/opencode",
    "/h/.c[]o]nfig/opencode",
    "/h/(.confi?|x)/opencode",
    "/h/.c+(o)nfig/opencode",
    "/h/@(.conf)ig/opencode",
    "/h/!(x)/opencode",
  ])("is true for %s", (p) => expect(patternReaches(p, DIR)).toBe(true));

  test.each([
    "/h/.cache/foo",
    "/h/.config/git/x",
    "/h/.cx*/opencode",
    "/h/.config",
    "/h/.cache/opencode/x",
    "/h/.configure/opencode/x",
    "/h/.x{a,b/opencode}/x",
    "/h/.c[[:alpha:]]x/opencode",
    "/h/.x(a|b)/opencode",
  ])("is false for %s", (p) => expect(patternReaches(p, DIR)).toBe(false));
});

describe("patternReaches on long wildcard runs", () => {
  const config = join(homedir(), ".config", "opencode");
  const parent = dirname(homedir());
  const stars = "*".repeat(200);
  const under = (segment: string): string =>
    join(parent, segment, ".config", "opencode", "x");

  test("a segment of 200 stars is matched quickly and correctly", () => {
    const last = basename(homedir()).toLowerCase().slice(-1);
    const started = performance.now();
    expect(patternReaches(under(`${stars}q`), config)).toBe(false);
    expect(patternReaches(under(`${stars}${last}`), config)).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test.each([
    ["*fig", true],
    ["?config", true],
    ["[.]config", true],
    ["[.config", false],
    ["[co*", true],
    ["*x*", false],
  ])("a wildcard segment %s against .config is %p", (segment, expected) => {
    expect(patternReaches(`${homedir()}/${segment}/opencode`, config)).toBe(
      expected,
    );
  });
});

describe("within on Windows paths", () => {
  const dir = "c:\\users\\me\\.config\\opencode";
  test.each([
    ["c:\\users\\me\\.config\\opencode\\opencode.json", true],
    ["c:\\users\\me\\.config\\opencode", true],
    ["c:\\users\\me\\proj\\a.ts", false],
    ["c:\\windows\\notepad.exe", false],
    ["d:\\users\\me\\.config\\opencode\\a", false],
  ])("%s is inside: %p", (path, expected) => {
    expect(within(path, dir, win32)).toBe(expected);
  });
});

describe("within", () => {
  test("a child named `..\\x` on POSIX is inside", () => {
    expect(within("/h/.config/opencode/..\\x", "/h/.config/opencode")).toBe(
      true,
    );
  });

  test("holds for the directory itself and a child", () => {
    expect(within("/h/.config/opencode", "/h/.config/opencode")).toBe(true);
    expect(within("/h/.config/opencode/a/b", "/h/.config/opencode")).toBe(true);
    expect(within("/H/.CONFIG/OPENCODE/a", "/h/.config/opencode")).toBe(true);
  });
  test("does not hold for a sibling with the same prefix or a parent", () => {
    expect(within("/h/.config/opencode2", "/h/.config/opencode")).toBe(false);
    expect(within("/h/.config", "/h/.config/opencode")).toBe(false);
  });
});

describe("pathWords", () => {
  test("keeps path-like words and drops quotes", () => {
    expect(pathWords("echo {} > '~/.c*/x'; cat a=$HOME/b")).toEqual([
      "~/.c*/x",
      "$HOME/b",
    ]);
  });
  test("keeps a substitution in one word", () => {
    expect(pathWords("echo x > /h/$(echo .config)/opencode/x")).toEqual([
      "/h/$(echo .config)/opencode/x",
    ]);
  });
  test("an unclosed substitution ends at the word", () => {
    expect(pathWords("echo /h/$(echo a /b/c")).toEqual(["/h/$(echo", "/b/c"]);
  });
  test("adds the path words of substitution bodies", () => {
    expect(pathWords("cp x $(echo ~/.c/a)")).toEqual([
      "$(echo ~/.c/a)",
      "~/.c/a",
    ]);
    expect(pathWords("cp x `echo ~/a`/b")).toEqual(["`echo ~/a`/b", "~/a"]);
  });
  test("is undefined past three nested substitutions", () => {
    expect(pathWords(": $(: $(: $(echo /a)))")).toEqual([
      "$(: $(: $(echo /a)))",
      "$(: $(echo /a))",
      "$(echo /a)",
      "/a",
    ]);
    expect(pathWords(": $(: `: $(: $(echo /a))`)")).toBeUndefined();
  });
  test("reads a backslash-newline as written", () => {
    expect(pathWords("echo x > /a/b\\\nc/d")).toEqual(["/a/b", "c/d"]);
    expect(pathWords(joinContinuedLines("echo x > /a/b\\\nc/d"))).toEqual([
      "/a/bc/d",
    ]);
  });
  test("does not split on braces or commas", () => {
    expect(pathWords("cp x /h/{.config,x}/opencode")).toEqual([
      "/h/{.config,x}/opencode",
    ]);
  });
  test("also keeps a glob group after the word has started", () => {
    expect(pathWords("echo x > ~/(.c*|x)/a; (cd /tmp)")).toEqual([
      "~/",
      "/a",
      "/tmp",
      "~/(.c*|x)/a",
    ]);
  });
  test("also keeps a quoted or escaped blank", () => {
    expect(pathWords('cp x ~/"a b"/c /d\\ e/f')).toEqual([
      "~/a",
      "b/c",
      "/d",
      "e/f",
      "~/a b/c",
      "/d e/f",
    ]);
  });
  test("also cuts a word at `:`", () => {
    expect(pathWords("docker run -v ~/.c*/a:/x img")).toEqual([
      "~/.c*/a:/x",
      "~/.c*/a",
      "/x",
    ]);
  });
});

describe("expandStart", () => {
  test("expands the XDG variable", () => {
    const saved = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = "/x";
    try {
      expect(expandStart("$XDG_CONFIG_HOME/opencode")).toBe("/x/opencode");
      expect(expandStart("$" + "{XDG_CONFIG_HOME}/opencode")).toBe(
        "/x/opencode",
      );
    } finally {
      if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = saved;
    }
  });
  test("takes the XDG value literally", () => {
    const saved = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = "/x$&y";
    try {
      expect(expandStart("$XDG_CONFIG_HOME/opencode")).toBe("/x$&y/opencode");
    } finally {
      if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = saved;
    }
  });
  test("expands home forms and file URLs", () => {
    expect(expandStart("~/a")).toMatch(/^\/.+\/a$/);
    expect(expandStart("$HOME/a")).toBe(expandStart("~/a"));
    expect(expandStart("$" + "{HOME}/a")).toBe(expandStart("~/a"));
    expect(expandStart("file:///tmp/a%20b")).toBe("/tmp/a b");
    expect(expandStart("rel/x")).toBe("rel/x");
  });
});

describe("physicalPath and reachesTarget on disk", () => {
  let tmp: string;
  beforeAll(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "reach-")));
    mkdirSync(join(tmp, ".config", "opencode"), { recursive: true });
    mkdirSync(join(tmp, "a", "target"), { recursive: true });
    symlinkSync(join(tmp, "a", "target"), join(tmp, "dirlink"));
    symlinkSync(join(tmp, ".config", "opencode"), join(tmp, "cfglink"));
    symlinkSync(join(tmp, "missing.json"), join(tmp, "dangling"));
    mkdirSync(join(tmp, "..cache"));
    writeFileSync(join(tmp, "..cache", "x"), "");
    symlinkSync(join(tmp, "a", "target"), join(tmp, "chain1"));
    for (let i = 2; i <= 9; i++) {
      symlinkSync(join(tmp, `chain${i - 1}`), join(tmp, `chain${i}`));
    }
    mkdirSync(join(tmp, "real", "sub"), { recursive: true });
    mkdirSync(join(tmp, "other"));
    symlinkSync(join(tmp, "real", "sub"), join(tmp, "other", "dl"));
    symlinkSync("../newfile.json", join(tmp, "real", "sub", "dangling"));
    symlinkSync(join(tmp, ".config", "opencode", "new.json"), join(tmp, "d1"));
    for (let i = 2; i <= 9; i++) {
      symlinkSync(join(tmp, `d${i - 1}`), join(tmp, `d${i}`));
    }
    mkdirSync(join(tmp, ".config", "opencode", "plugins"));
    mkdirSync(join(tmp, "proj"));
    symlinkSync(
      join(tmp, ".config", "opencode", "plugins"),
      join(tmp, "proj", "sub2"),
    );
    symlinkSync("sub2/../x.json", join(tmp, "proj", "l"));
    symlinkSync(join(tmp, "loop2"), join(tmp, "loop1"));
    symlinkSync(join(tmp, "loop1"), join(tmp, "loop2"));
  });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  test("follows a link to a directory", () => {
    expect(physicalPath(join(tmp, "dirlink", "f.txt"))).toBe(
      join(tmp, "a", "target", "f.txt"),
    );
  });
  test("goes up from the link target on a parent step", () => {
    expect(physicalPath(`${tmp}/dirlink/../sibling`)).toBe(
      join(dirname(join(tmp, "a", "target")), "sibling"),
    );
  });
  test("follows a dangling link to where a write would land", () => {
    expect(physicalPath(join(tmp, "dangling"))).toBe(join(tmp, "missing.json"));
  });
  test("resolves a relative dangling link from its physical directory", () => {
    expect(physicalPath(join(tmp, "other", "dl", "dangling"))).toBe(
      join(tmp, "real", "newfile.json"),
    );
  });
  test("keeps the missing tail under a missing directory", () => {
    expect(physicalPath(join(tmp, "nope", "deeper", "f"))).toBe(
      join(tmp, "nope", "deeper", "f"),
    );
  });
  test("a nine-link chain neither throws nor loops", () => {
    expect(physicalPath(join(tmp, "chain9", "x"))).toBe(
      join(tmp, "a", "target", "x"),
    );
    expect(() => physicalPath(join(tmp, "loop1", "x"))).not.toThrow();
  });
  test("resolves a dangling link's own parent step physically", () => {
    expect(physicalPath(join(tmp, "proj", "l"))).toBe(
      join(tmp, ".config", "opencode", "x.json"),
    );
  });
  test("reachesTarget routes a dangling chain longer than the link limit", () => {
    const target = join(tmp, ".config", "opencode");
    expect(reachesTarget(join(tmp, "d8"), [], [target])).toBe(true);
    expect(reachesTarget(join(tmp, "d9"), [], [target])).toBe(true);
    expect(reachesTarget(join(tmp, "loop1", "x"), [], [target])).toBe(true);
  });
  test("a name starting with two dots is not a parent step", () => {
    expect(physicalPath(`${tmp}/..cache/x`)).toBe(join(tmp, "..cache", "x"));
  });

  test("reachesTarget uses the unresolved form after a link", () => {
    const target = join(tmp, ".config", "opencode");
    expect(reachesTarget(`${tmp}/cfglink/../opencode/y`, [], [target])).toBe(
      true,
    );
    expect(reachesTarget(`${tmp}/cfglink/../other/y`, [], [target])).toBe(
      false,
    );
  });
  test("reachesTarget follows a link and resolves relative words", () => {
    const target = join(tmp, ".config", "opencode");
    expect(
      reachesTarget(join(tmp, "cfglink", "opencode.json"), [], [target]),
    ).toBe(true);
    expect(reachesTarget("cfglink/x", [tmp], [target])).toBe(true);
    expect(reachesTarget("dirlink/x", [tmp], [target])).toBe(false);
  });
  test("reachesTarget lets a leading variable stand for a leading part", () => {
    const target = join(tmp, ".config", "opencode");
    expect(reachesTarget("$h/.c*/opencode/x", [], [target])).toBe(true);
    expect(reachesTarget("$h/opencode", [], [target])).toBe(true);
    expect(reachesTarget("$h/notes.txt", [], [target])).toBe(false);
    expect(reachesTarget("$h", [], [target])).toBe(false);
  });
  test("reachesTarget matches a pattern word", () => {
    expect(
      reachesTarget(
        `${tmp}/.c*/opencode/perm*`,
        [],
        [join(tmp, ".config", "opencode")],
      ),
    ).toBe(true);
  });
  test("reachesTarget routes a word over the length limit", () => {
    const long = `${tmp}/cfglink/${"a/".repeat(3000)}x`;
    expect(reachesTarget(long, [], [join(tmp, ".config", "opencode")])).toBe(
      true,
    );
  });
});
