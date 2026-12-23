// The files and directories that the protected-config check guards.

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { LINKED_ENTRIES } from "./protected-config-entries.ts";
import { physicalPath } from "./protected-config-reach.ts";
import { reviewerLocationTargets } from "./reviewer-location-targets.ts";
import { within } from "./shell-pattern-segments.ts";

/** OpenCode's own config directory, below the home directory. */
export const CONFIG_DIR_SUFFIX = ".config/opencode";

/** The protected directory in its stated and physical forms, and OpenCode's
 *  own config directory. */
export function configDirectories(
  protectedPaths: ReadonlySet<string>,
): string[] {
  const directories = new Set<string>();
  for (const path of protectedPaths) directories.add(dirname(path));
  directories.add(join(homedir(), CONFIG_DIR_SUFFIX));
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg && isAbsolute(xdg)) directories.add(join(xdg, "opencode"));
  for (const directory of [...directories])
    directories.add(physicalPath(directory));
  return [...directories];
}

/** The config directories, the real location of each linked entry that lives
 *  outside them, and what a reviewer session loads from its location. */
export function reachTargets(protectedPaths: ReadonlySet<string>): string[] {
  const directories = configDirectories(protectedPaths);
  const targets = new Set(directories);
  for (const directory of directories) {
    for (const name of LINKED_ENTRIES) {
      const real = physicalPath(join(directory, name));
      if (!directories.some((known) => within(real, known))) targets.add(real);
    }
  }
  for (const path of reviewerLocationTargets()) targets.add(path);
  for (const path of protectedPaths) targets.add(path);
  return [...targets];
}

/** The config file's path as stated and as it is on disk. */
export function protectedPathForms(protectedPath: string): Set<string> {
  const forms = new Set([expandHome(protectedPath)]);
  try {
    forms.add(realpathSync(protectedPath));
  } catch {
    // A file that does not exist yet has no real path; the resolved form stands.
  }
  return forms;
}

/** The directories of those paths in lower case, but not the root. */
export function protectedDirectories(
  protectedPaths: ReadonlySet<string>,
): string[] {
  const directories = new Set<string>();
  for (const path of protectedPaths) {
    const directory = dirname(path).toLowerCase();
    if (directory.length > 1) directories.add(directory);
  }
  return [...directories];
}

export function expandHome(text: string): string {
  if (text === "~") return homedir();
  if (text.startsWith("~/")) return resolve(homedir(), text.slice(2));
  return resolve(text);
}
