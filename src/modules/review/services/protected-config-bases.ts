import { isAbsolute, resolve } from "node:path";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { asObjectLike } from "../../../utils/is-record.ts";

/** Directories a relative path in `request` is resolved against: the given
 *  directories, and the stated `workdir`, a relative one taken from each of
 *  them. */
export function baseDirectories(
  request: PermissionRequest,
  directories: readonly string[],
): string[] {
  const toolInput = asObjectLike(request.metadata.toolInput);
  const found = [...directories];
  for (const value of [request.metadata.workdir, toolInput?.workdir]) {
    if (typeof value !== "string" || value === "") continue;
    found.push(value);
    if (isAbsolute(value)) continue;
    for (const directory of directories) {
      if (isAbsolute(directory)) found.push(resolve(directory, value));
    }
  }
  return [
    ...new Set(found.filter((base) => base.length > 0 && isAbsolute(base))),
  ];
}
