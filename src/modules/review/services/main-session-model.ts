import { isProviderModelId } from "../../config/services/reviewer-model.ts";

export type SessionStart =
  { by: "user" } | { by: "session"; sessionID: string } | { by: "unknown" };

export interface SessionModelReader {
  session(
    id: string,
  ): Promise<{ parentID?: string; model?: string } | undefined>;
  newestAnswerModel(id: string): Promise<string | undefined>;
  startedBy(id: string): Promise<SessionStart>;
}

interface SessionRef {
  parentID?: string;
  model?: string;
}

type Step =
  { done: true; model: string | undefined } | { done: false; next: string };

const MAX_STEPS = 8;

async function mainModel(
  reader: SessionModelReader,
  id: string,
  session: SessionRef,
): Promise<string | undefined> {
  if (isProviderModelId(session.model)) return session.model;
  const answer = await reader.newestAnswerModel(id);
  return isProviderModelId(answer) ? answer : undefined;
}

async function nextUp(
  reader: SessionModelReader,
  id: string,
  session: SessionRef,
): Promise<Step> {
  if (session.parentID !== undefined)
    return { done: false, next: session.parentID };
  const start = await reader.startedBy(id);
  if (start.by === "session") return { done: false, next: start.sessionID };
  if (start.by === "unknown") return { done: true, model: undefined };
  return { done: true, model: await mainModel(reader, id, session) };
}

async function walk(
  reader: SessionModelReader,
  sessionID: string,
): Promise<string | undefined> {
  const visited = new Set<string>();
  let current = sessionID;
  for (let steps = 0; ; steps += 1) {
    if (visited.has(current)) return undefined;
    visited.add(current);
    // biome-ignore lint/performance/noAwaitInLoops: walks the session ancestry one step at a time; the next session is only known from the one just read
    const session = await reader.session(current);
    if (session === undefined) return undefined;
    const step = await nextUp(reader, current, session);
    if (step.done) return step.model;
    if (steps >= MAX_STEPS) return undefined;
    current = step.next;
  }
}

export async function mainSessionModel(
  reader: SessionModelReader,
  sessionID: string,
): Promise<string | undefined> {
  try {
    return await walk(reader, sessionID);
  } catch {
    return undefined;
  }
}
