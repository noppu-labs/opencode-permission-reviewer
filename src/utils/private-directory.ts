import { chmod, lstat, mkdir } from "node:fs/promises";
import { hasErrorCode } from "./errno.ts";

/** Create `directory` (absolute) if missing and make it private to this user.
 *  A symlink, a non-directory or a directory owned by someone else is refused
 *  rather than reused. Only the last path component is checked for a link;
 *  parent directories are followed. */
export async function ensurePrivateDirectory(
  directory: string,
): Promise<string> {
  // mkdir reports EEXIST for a regular file; lstat below gives the clearer error.
  await mkdir(directory, { recursive: true, mode: 0o700 }).catch(
    (error: unknown) => {
      if (!hasErrorCode(error, "EEXIST")) throw error;
    },
  );
  const info = await lstat(directory);
  if (!info.isDirectory())
    throw new Error(`reviewer isolation path ${directory} is not a directory`);
  if (process.getuid && info.uid !== process.getuid())
    throw new Error(
      `reviewer isolation path ${directory} belongs to another user (uid ${info.uid})`,
    );
  await chmod(directory, 0o700);
  return directory;
}
