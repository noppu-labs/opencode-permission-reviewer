import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

const NAME = /^opencode-reviewer-(\d+)-/;
const MIN_AGE_MS = 24 * 60 * 60 * 1000;

function processIsAlive(pid: number): boolean {
  // Signal 0 only probes. EPERM means the process exists under another user.
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Remove reviewer locations a crashed process left behind: a real directory
 *  named for a process that is gone, untouched for 24 hours. Best effort. */
export async function removeAbandonedLocations(
  base: string,
  options: { now?: number; isAlive?: (pid: number) => boolean } = {},
): Promise<void> {
  const now = options.now ?? Date.now();
  const isAlive = options.isAlive ?? processIsAlive;
  try {
    const names = await readdir(base);
    await Promise.all(
      names.map(async (name) => {
        const pid = Number(NAME.exec(name)?.[1]);
        // pid 0 would probe this process group.
        // The pid check only sees this PID namespace. A live location is refreshed
        // at least hourly, so only one untouched for 24 hours whose process is not
        // visible here is removed.
        if (!Number.isSafeInteger(pid) || pid <= 0 || isAlive(pid)) return;
        const path = join(base, name);
        try {
          const info = await lstat(path);
          if (!info.isDirectory() || now - info.mtimeMs < MIN_AGE_MS) return;
          await rm(path, { recursive: true, force: true });
        } catch {
          // One unreadable entry does not stop the scan.
        }
      }),
    );
  } catch {
    // A missing or unreadable base has nothing to clean.
  }
}
