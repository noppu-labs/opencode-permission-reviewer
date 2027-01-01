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

type ForkSource =
  { by: "source"; id: string } | { by: "own" } | { by: "unknown" };

interface Walk {
  reader: SessionModelReader;
  steps: number;
}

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

function advance(walk: Walk): boolean {
  walk.steps += 1;
  return walk.steps <= MAX_STEPS;
}

async function forkSource(walk: Walk, sourceID: string): Promise<ForkSource> {
  let current = sourceID;
  for (;;) {
    if (!advance(walk)) return { by: "unknown" };
    // biome-ignore lint/performance/noAwaitInLoops: follows the source chain of a fork one step at a time; the next source is only known from the one just read
    const source = await walk.reader.session(current);
    if (source === undefined) return { by: "own" };
    if (source.parentID !== undefined) return { by: "source", id: current };
    if (source.fork === undefined) return { by: "own" };
    current = source.fork;
  }
}

async function go(
  walk: Walk,
  id: string,
  child: string | undefined,
  path: ReadonlySet<string>,
): Promise<string | undefined> {
  if (!advance(walk)) return undefined;
  return modelFrom(walk, id, child, path);
}

async function childWay(
  walk: Walk,
  child: string | undefined,
  path: ReadonlySet<string>,
): Promise<{ done: true; model: string | undefined } | { done: false }> {
  if (child === undefined) return { done: true, model: undefined };
  const start = await walk.reader.startedBy(child);
  if (start.by === "user") return { done: false };
  if (start.by === "session")
    return {
      done: true,
      model: await go(walk, start.sessionID, undefined, path),
    };
  return { done: true, model: undefined };
}

async function forkModel(
  walk: Walk,
  id: string,
  session: SessionRef,
  path: ReadonlySet<string>,
): Promise<string | undefined> {
  if (session.fork === undefined) return mainModel(walk.reader, id, session);
  const source = await forkSource(walk, session.fork);
  if (source.by === "own") return mainModel(walk.reader, id, session);
  if (source.by === "unknown") return undefined;
  return modelFrom(walk, source.id, undefined, path);
}

async function mainSession(
  walk: Walk,
  id: string,
  session: SessionRef,
  child: string | undefined,
  path: ReadonlySet<string>,
): Promise<string | undefined> {
  const start = await walk.reader.startedBy(id);
  if (start.by === "session") return go(walk, start.sessionID, undefined, path);
  if (start.by === "unknown") return undefined;
  if (start.by === "nobody") {
    // A command that runs in a subagent stores its message only in the child.
    const step = await childWay(walk, child, path);
    if (step.done) return step.model;
  }
  return forkModel(walk, id, session, path);
}

async function parentSession(
  walk: Walk,
  id: string,
  parentID: string,
  path: ReadonlySet<string>,
): Promise<string | undefined> {
  const start = await walk.reader.startedBy(id);
  if (start.by !== "session" || start.sessionID === parentID)
    return go(walk, parentID, id, path);
  const parentModel = await go(walk, parentID, id, path);
  const senderModel = await go(walk, start.sessionID, undefined, path);
  return parentModel !== undefined && parentModel === senderModel
    ? parentModel
    : undefined;
}

async function modelFrom(
  walk: Walk,
  id: string,
  child: string | undefined,
  path: ReadonlySet<string>,
): Promise<string | undefined> {
  if (path.has(id)) return undefined;
  const nextPath = new Set(path);
  nextPath.add(id);
  const session = await walk.reader.session(id);
  if (session === undefined) return undefined;
  const parentID = session.parentID;
  if (parentID !== undefined)
    return parentSession(walk, id, parentID, nextPath);
  return mainSession(walk, id, session, child, nextPath);
}

export async function mainSessionModel(
  reader: SessionModelReader,
  sessionID: string,
): Promise<string | undefined> {
  try {
    const walk: Walk = { reader, steps: 0 };
    return await modelFrom(walk, sessionID, undefined, new Set());
  } catch {
    return undefined;
  }
}
