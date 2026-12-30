import type { SessionRef } from "../../modules/review/services/main-session-model.ts";
import { isRecord } from "../../utils/is-record.ts";

export function modelText(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const { id, providerID } = value;
  if (typeof id !== "string" || typeof providerID !== "string")
    return undefined;
  if (id === "" || providerID === "") return undefined;
  return `${providerID}/${id}`;
}

export function sessionRef(payload: unknown): SessionRef | undefined {
  if (!isRecord(payload)) return undefined;
  const parentID =
    typeof payload.parentID === "string" && payload.parentID !== ""
      ? payload.parentID
      : undefined;
  const model = modelText(payload.model);
  const fork =
    isRecord(payload.fork) &&
    typeof payload.fork.sessionID === "string" &&
    payload.fork.sessionID !== ""
      ? payload.fork.sessionID
      : undefined;
  return {
    ...(parentID === undefined ? {} : { parentID }),
    ...(model === undefined ? {} : { model }),
    ...(fork === undefined ? {} : { fork }),
  };
}
