import { afterEach, describe, expect, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvedEvidenceRoots } from "../src/modules/evidence/files/evidence-path-policy.ts";
import {
  temporaryEvidenceRoot,
  temporaryFolders,
} from "../src/modules/evidence/files/temporary-folders.ts";

const temporaryDirectories: string[] = [];

async function fixture(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "approval-reviewer-temp-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function patchEnvironment(
  changes: Record<string, string | undefined>,
): () => void {
  const previous = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(changes)) {
    previous.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  return () => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

const openCodeFolders = [
  {
    name: "data",
    variable: "XDG_DATA_HOME",
    fallback: join(".local", "share"),
  },
  { name: "cache", variable: "XDG_CACHE_HOME", fallback: ".cache" },
  { name: "config", variable: "XDG_CONFIG_HOME", fallback: ".config" },
  {
    name: "state",
    variable: "XDG_STATE_HOME",
    fallback: join(".local", "state"),
  },
] as const;

function withoutXdg(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  const changes: Record<string, string | undefined> = {};
  for (const { variable } of openCodeFolders) changes[variable] = undefined;
  return { ...changes, ...overrides };
}

describe("temporary folders", () => {
  test("a relative TMPDIR leaves only /tmp/opencode", () => {
    const restore = patchEnvironment({ TMPDIR: "relative-temp" });
    try {
      expect(temporaryFolders()).toEqual(["/tmp/opencode"]);
    } finally {
      restore();
    }
  });

  test.each([
    ["empty", ""],
    ["missing", undefined],
    ["with a trailing slash", "/tmp/"],
  ] as const)("TMPDIR %s leaves no repeat and no error", (_label, value) => {
    const restore = patchEnvironment({ TMPDIR: value });
    try {
      const folders = temporaryFolders();
      expect(folders).toEqual(["/tmp/opencode"]);
      expect(new Set(folders).size).toBe(folders.length);
    } finally {
      restore();
    }
  });

  test("an absolute TMPDIR adds its opencode folder without repeats", async () => {
    const parent = await fixture();
    const restore = patchEnvironment({ TMPDIR: parent });
    try {
      expect(temporaryFolders()).toEqual([
        "/tmp/opencode",
        join(parent, "opencode"),
      ]);
    } finally {
      restore();
    }
  });
});

describe("temporary evidence roots", () => {
  test("a folder below a linked parent is returned by its real path", async () => {
    const parent = await fixture();
    const home = await fixture();
    const realParent = join(parent, "real");
    const linkedParent = join(parent, "linked");
    const folder = join(realParent, "opencode");
    await mkdir(folder, { recursive: true });
    await symlink(realParent, linkedParent);
    const restore = patchEnvironment(withoutXdg());
    try {
      expect(
        await temporaryEvidenceRoot(join(linkedParent, "opencode"), home),
      ).toBe(await realpath(folder));
    } finally {
      restore();
    }
  });

  test("a link at the folder itself is not a root", async () => {
    const parent = await fixture();
    const home = await fixture();
    const target = join(parent, "target");
    const link = join(parent, "opencode");
    await mkdir(target);
    await symlink(target, link);
    const restore = patchEnvironment(withoutXdg());
    try {
      expect(await temporaryEvidenceRoot(link, home)).toBeUndefined();
    } finally {
      restore();
    }
  });

  test("a group- or world-writable folder is not a root", async () => {
    const parent = await fixture();
    const home = await fixture();
    const folder = join(parent, "opencode");
    await mkdir(folder);
    await chmod(folder, 0o777);
    const restore = patchEnvironment(withoutXdg());
    try {
      expect(await temporaryEvidenceRoot(folder, home)).toBeUndefined();
    } finally {
      restore();
    }
  });

  test("a plain file is not a root", async () => {
    const parent = await fixture();
    const home = await fixture();
    const file = join(parent, "opencode");
    await writeFile(file, "x");
    const restore = patchEnvironment(withoutXdg());
    try {
      expect(await temporaryEvidenceRoot(file, home)).toBeUndefined();
    } finally {
      restore();
    }
  });

  test("a missing folder is not a root", async () => {
    const parent = await fixture();
    const home = await fixture();
    const restore = patchEnvironment(withoutXdg());
    try {
      expect(
        await temporaryEvidenceRoot(join(parent, "opencode"), home),
      ).toBeUndefined();
    } finally {
      restore();
    }
  });

  for (const entry of openCodeFolders) {
    test(`${entry.name} folder at its default place is not a root`, async () => {
      const home = await fixture();
      const folder = join(home, entry.fallback, "opencode");
      await mkdir(folder, { recursive: true });
      const restore = patchEnvironment(withoutXdg());
      try {
        expect(await temporaryEvidenceRoot(folder, home)).toBeUndefined();
      } finally {
        restore();
      }
    });

    test(`${entry.name} folder under its XDG variable is not a root`, async () => {
      const home = await fixture();
      const base = await fixture();
      const folder = join(base, "opencode");
      await mkdir(folder, { recursive: true });
      const restore = patchEnvironment(withoutXdg({ [entry.variable]: base }));
      try {
        expect(await temporaryEvidenceRoot(folder, home)).toBeUndefined();
      } finally {
        restore();
      }
    });

    test(`a folder inside the ${entry.name} folder is not a root`, async () => {
      const home = await fixture();
      const folder = join(home, entry.fallback, "opencode", "child");
      await mkdir(folder, { recursive: true });
      const restore = patchEnvironment(withoutXdg());
      try {
        expect(await temporaryEvidenceRoot(folder, home)).toBeUndefined();
      } finally {
        restore();
      }
    });
  }

  test("an OpenCode folder reached through a linked base is still not a root", async () => {
    const home = await fixture();
    const base = await fixture();
    const realBase = join(base, "real");
    const linkedBase = join(base, "linked");
    await mkdir(realBase);
    await symlink(realBase, linkedBase);
    const folder = join(realBase, "opencode");
    await mkdir(folder);
    const restore = patchEnvironment(withoutXdg({ XDG_DATA_HOME: linkedBase }));
    try {
      expect(await temporaryEvidenceRoot(folder, home)).toBeUndefined();
    } finally {
      restore();
    }
  });
});

describe("approved evidence roots with temp folders", () => {
  test("two real temp folders are both roots", async () => {
    const first = join(await fixture(), "opencode");
    const second = join(await fixture(), "opencode");
    await mkdir(first);
    await mkdir(second);
    const restore = patchEnvironment(withoutXdg());
    try {
      const roots = await approvedEvidenceRoots("/somewhere", undefined, [
        first,
        second,
      ]);
      expect(roots).toContain(await realpath(first));
      expect(roots).toContain(await realpath(second));
    } finally {
      restore();
    }
  });

  test("the same folder twice, or by two names, is one root", async () => {
    const parent = await fixture();
    const realParent = join(parent, "real");
    const linkedParent = join(parent, "linked");
    const folder = join(realParent, "opencode");
    await mkdir(folder, { recursive: true });
    await symlink(realParent, linkedParent);
    const expected = await realpath(folder);
    const restore = patchEnvironment(withoutXdg());
    try {
      const repeated = await approvedEvidenceRoots("/somewhere", undefined, [
        folder,
        folder,
      ]);
      expect(repeated.filter((root) => root === expected)).toHaveLength(1);
      const aliased = await approvedEvidenceRoots("/somewhere", undefined, [
        folder,
        join(linkedParent, "opencode"),
      ]);
      expect(aliased.filter((root) => root === expected)).toHaveLength(1);
    } finally {
      restore();
    }
  });
});
