import { isFollowedModelId } from "../../config/services/reviewer-model.ts";

export type SessionStart =
  | { by: "user" }
  | { by: "session"; sessionID: string }
  | { by: "nobody" }
  | { by: "unknown" };

export interface SessionRef {
  parentID?: string;
  model?: string;
  /** The session this one was forked from. */
  fork?: string;
}

export interface SessionModelReader {
  session(id: string): Promise<SessionRef | undefined>;
  newestAnswerModel(id: string): Promise<string | undefined>;
  startedBy(id: string): Promise<SessionStart>;
}

type Step =
  | { done: true; model: string | undefined }
  | {
      done: false;
      next: string;
      child: string | undefined;
      steps: number;
    };

type ForkSource =
  | { by: "parent"; id: string; child: string; steps: number }
  | { by: "own" }
  | { by: "unknown" };

const MAX_STEPS = 8;

async function mainModel(
  reader: SessionModelReader,
  id: string,
  session: SessionRef,
): Promise<string | undefined> {
  if (isFollowedModelId(session.model)) return session.model;
  const answer = await reader.newestAnswerModel(id);
  return isFollowedModelId(answer) ? answer : undefined;
}

async function forkSource(
  reader: SessionModelReader,
  sourceID: string,
  steps: number,
): Promise<ForkSource> {
  let current = sourceID;
  for (let used = steps + 1; used <= MAX_STEPS; used += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: follows the source chain of a fork one step at a time; the next source is only known from the one just read
    const source = await reader.session(current);
    if (source === undefined) return { by: "own" };
    if (source.parentID !== undefined)
      return { by: "parent", id: source.parentID, child: current, steps: used };
    if (source.fork === undefined) return { by: "own" };
    current = source.fork;
  }
  return { by: "unknown" };
}

async function childStartStep(
  reader: SessionModelReader,
  child: string | undefined,
  steps: number,
): Promise<Step | undefined> {
  if (child === undefined) return { done: true, model: undefined };
  const start = await reader.startedBy(child);
  if (start.by === "user") return undefined;
  if (start.by === "session")
    return {
      done: false,
      next: start.sessionID,
      child: undefined,
      steps: steps + 1,
    };
  return { done: true, model: undefined };
}

async function nextUp(
  reader: SessionModelReader,
  id: string,
  session: SessionRef,
  steps: number,
  child: string | undefined,
): Promise<Step> {
  if (session.parentID !== undefined)
    return {
      done: false,
      next: session.parentID,
      child: id,
      steps: steps + 1,
    };
  const start = await reader.startedBy(id);
  if (start.by === "session")
    return {
      done: false,
      next: start.sessionID,
      child: undefined,
      steps: steps + 1,
    };
  if (start.by === "unknown") return { done: true, model: undefined };
  if (start.by === "nobody") {
    // A command that runs in a subagent stores its message only in the child.
    const step = await childStartStep(reader, child, steps);
    if (step !== undefined) return step;
  }
  if (session.fork === undefined)
    return { done: true, model: await mainModel(reader, id, session) };
  const source = await forkSource(reader, session.fork, steps);
  if (source.by === "own")
    return { done: true, model: await mainModel(reader, id, session) };
  if (source.by === "unknown") return { done: true, model: undefined };
  return {
    done: false,
    next: source.id,
    child: source.child,
    steps: source.steps + 1,
  };
}

async function walk(
  reader: SessionModelReader,
  sessionID: string,
): Promise<string | undefined> {
  const visited = new Set<string>();
  let current = sessionID;
  let child: string | undefined;
  let steps = 0;
  for (;;) {
    if (visited.has(current)) return undefined;
    visited.add(current);
    // biome-ignore lint/performance/noAwaitInLoops: walks the session ancestry one step at a time; the next session is only known from the one just read
    const session = await reader.session(current);
    if (session === undefined) return undefined;
    const step = await nextUp(reader, current, session, steps, child);
    if (step.done) return step.model;
    if (step.steps > MAX_STEPS) return undefined;
    steps = step.steps;
    current = step.next;
    child = step.child;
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
