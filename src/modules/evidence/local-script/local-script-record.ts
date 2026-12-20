// Local script evidence records (the interpreter, the script path and what
// reading the file returned, with content signals when it was included) and
// the bounded text they are reported in.

import { boundedEvidenceJson } from "../files/bounded-evidence-json.ts";
import { analyzeScriptContent } from "../files/evidence-signals.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import type { EvidenceRecord } from "../files/shortened-content.ts";

export function recordFor(
  interpreter: string,
  path: string,
  file: FileEvidence,
): EvidenceRecord {
  return {
    kind: "local_script",
    interpreter,
    path,
    status: file.status,
    ...(file.reason === undefined ? {} : { reason: file.reason }),
    ...(file.size === undefined ? {} : { size: file.size }),
    ...(file.includedBytes === undefined
      ? {}
      : { includedBytes: file.includedBytes }),
    ...(file.includedSha256 === undefined
      ? {}
      : { includedSha256: file.includedSha256 }),
    ...(file.content === undefined
      ? {}
      : {
          signals: analyzeScriptContent(file.content),
          content: file.content,
        }),
  };
}

export function localScriptText(
  records: EvidenceRecord[],
  maxChars: number,
): string {
  if (records.length === 0) return "";
  return `LOCAL_SCRIPT_ANALYSIS\n${boundedEvidenceJson(records, maxChars, "local_script_enrichment")}`;
}
