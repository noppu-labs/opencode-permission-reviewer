import { afterEach, beforeEach } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Where a script of the tree sits: the text it prints names its folder. */
const FOLDERS = { TOP: ".", DEEP: "deep", INNER: "deep/er" } as const;

export interface LinkedTree {
  /** The approved root. */
  root: string;
  /** A directory outside the approved roots. */
  outside: string;
}

/**
 * A fresh tree of real folders and links per test:
 *
 *   link -> deep/er        chain -> link           sibling -> plain
 *   out -> <outside>/in    private -> .ssh/keys
 *
 * with `p.sh`, `p.py` and `p.js` in `.`, `deep`, `deep/er`, `.ssh` and the outside directory.
 */
export function useLinkedTree(): LinkedTree {
  const tree: LinkedTree = { root: "", outside: "" };
  beforeEach(async () => {
    tree.root = await temporary("linked-paths-");
    tree.outside = await temporary("linked-paths-outside-");
    const { root, outside } = tree;
    await Promise.all(
      [
        join(root, "deep/er"),
        join(root, "plain"),
        join(root, ".ssh/keys"),
        join(outside, "in"),
      ].map((path) => mkdir(path, { recursive: true })),
    );
    await Promise.all([
      ...Object.entries(FOLDERS).map(([mark, folder]) =>
        scripts(join(root, folder), mark),
      ),
      scripts(join(root, ".ssh"), "PRIVATE"),
      scripts(outside, "OUTSIDE"),
      symlink("deep/er", join(root, "link")),
      symlink("link", join(root, "chain")),
      symlink("plain", join(root, "sibling")),
      symlink(".ssh/keys", join(root, "private")),
      symlink(join(outside, "in"), join(root, "out")),
    ]);
  });
  afterEach(async () => {
    await rm(tree.root, { recursive: true });
    await rm(tree.outside, { recursive: true });
  });
  return tree;
}

async function temporary(prefix: string): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), prefix)));
}

async function scripts(folder: string, mark: string): Promise<void> {
  await Promise.all([
    Bun.write(join(folder, "p.sh"), `echo ${mark}\n`),
    Bun.write(join(folder, "p.py"), `print("${mark}")\n`),
    Bun.write(join(folder, "p.js"), `console.log("${mark}");\n`),
  ]);
}
