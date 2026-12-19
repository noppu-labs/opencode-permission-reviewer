import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import { buildEvidence } from "../src/modules/context/services/prompt/context.ts";
import { request } from "./helpers.ts";

// Built by concatenation so secret scanners do not flag this file.
export const QUOTED_SECRET = "abcdef" + "1234567890XYZ";
export const QUOTED_ASSIGNMENT = `token = "${QUOTED_SECRET}"`;

/** The final evidence text the reviewer sees for this enrichment text. */
export function evidenceWith(enrichment: string): string {
  return buildEvidence(
    {
      request: request(),
      directory: "/repo",
      worktree: "/repo",
      transcript: "",
      intentHistory: "",
      enrichment,
      sshAudit: [],
    },
    DEFAULT_CONFIG,
  );
}

// Key markers and body built by concatenation so secret scanners do not flag
// this file. The body is a base64 run long enough for the key-body rules.
export const KEY_BEGIN = "-----BEGIN " + "PRIVATE KEY-----";
export const KEY_END = "-----END " + "PRIVATE KEY-----";
export const KEY_BODY =
  "MIIEvQIBADANBgkq" + "hkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7";
