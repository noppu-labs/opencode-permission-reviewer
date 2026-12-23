// What the ssh evidence leaves out of redirected files because of private keys.

import { REDACT } from "../../../utils/redact.ts";
import { isSensitiveContent } from "../files/evidence-content.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import type { StdinEvidence } from "./ssh-stdin-source.ts";

/** The redaction of a private key runs from one marker to another or to the
 *  end of the evidence, so a marker in one file could hide the next one. */
const KEY_MARKER = /-----(?:BEGIN|END) [A-Z ]*PRIVATE KEY/g;

const MARKER_REASON = "private key marker";
/** Not longer than the content fields it stands for. */
const HELD_BACK =
  "the content is not shown because a private key or credential may be involved";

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

/** The file, blocked when its content or its path holds a marker. Such a path
 *  may be the key itself (`<` written for `<<<`), so none of it is kept. */
export function withoutKeyMarkers(file: FileEvidence): FileEvidence {
  if (JSON.stringify(file).search(KEY_MARKER) < 0) return file;
  return {
    source: "file",
    path: file.path.search(KEY_MARKER) < 0 ? file.path : REDACT("pem"),
    status: "blocked",
    reason: MARKER_REASON,
  };
}

/** Whether the file was blocked for its content, which may be a part of a
 *  private key. The evidence does not tell a key from another credential. */
export function mayHoldPrivateKey(found: StdinEvidence | undefined): boolean {
  if (found?.path === undefined) return false;
  return isSensitiveContent(found) || found.reason === MARKER_REASON;
}

/** What is known of the file without its content, its size or its hash. */
export function withoutContent(found: StdinEvidence): StdinEvidence {
  if (found.path === undefined) return found;
  const { source, path, status, reason, times } = found;
  const known =
    status === "included" || status === "truncated"
      ? { status: "blocked" as const, reason: HELD_BACK }
      : { status, ...(reason === undefined ? {} : { reason }) };
  return { source, path, ...known, ...(times === undefined ? {} : { times }) };
}
