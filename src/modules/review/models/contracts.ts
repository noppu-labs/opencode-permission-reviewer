import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { SessionSteering } from "../../../kernel/session-steering.ts";

export interface NormalizedReviewRequest {
  reviewID: string;
  hostRequestID?: string;
  host: "v1" | "v2";
  hostVersion: string;
  generation: string;
  directory: string;
  nativeAction: string;
  actionEvidenceComplete: boolean;
  steering?: SessionSteering;
  request: PermissionRequest;
}

/** Receiving an approval does not prove that a tool executed. */
export type ApplicationResult =
  | "evaluation-returned"
  | "reply-accepted"
  | "human-pending"
  | "superseded"
  | "cancelled"
  | "unknown";
