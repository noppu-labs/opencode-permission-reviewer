// What the ssh evidence leaves out of redirected files because of private keys.

import { REDACT } from "../../../utils/redact.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import type { StdinEvidence } from "./ssh-stdin-source.ts";

/** The redaction of a private key runs from one marker to another or to the
 *  end of the evidence, so a marker in one file could hide the next one. */
const KEY_MARKER = /-----(?:BEGIN|END) [A-Z ]*PRIVATE KEY/g;

const HELD_BACK =
  "the content is not shown because the command involves a private key header";

/** Whether a private key header or end marker is in the command or a record,
 *  before redaction. The rest of that key may be in a redirected file, where
 *  the redaction of single runs would leave parts of it. */
export function involvesPrivateKey(
  command: string,
  records: readonly Record<string, unknown>[],
): boolean {
  return [command, JSON.stringify(records)].some(
    (text) => text.search(KEY_MARKER) >= 0,
  );
}

/** The file, blocked when it holds a marker itself. */
export function withoutKeyMarkers(file: FileEvidence): FileEvidence {
  if (JSON.stringify(file).search(KEY_MARKER) < 0) return file;
  return {
    source: "file",
    path: file.path.replace(KEY_MARKER, REDACT("pem")),
    status: "blocked",
    reason: "private key marker",
  };
}

/** What is known of the file without its content, its size or its hash. */
export function withoutContent(found: StdinEvidence): StdinEvidence {
  if (found.path === undefined) return found;
  const { source, path, status, reason } = found;
  return status === "included" || status === "truncated"
    ? { source, path, status: "blocked", reason: HELD_BACK }
    : { source, path, status, ...(reason === undefined ? {} : { reason }) };
}
