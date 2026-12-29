import type { AskDecision } from "../../../kernel/actor-context-types.ts";
import { isRecord } from "../../../utils/is-record.ts";
import type { Logger } from "../../../utils/logger.ts";
import {
  parseAsked,
  parseReply,
  parseReplyTarget,
  UNANSWERED,
} from "./ask-events.ts";
import { PendingAsks } from "./pending-asks.ts";

/**
 * Captures user answers to agent ask dialogs (the `question` tool) from the
 * OpenCode event stream and exposes them as compact, session-scoped
 * authorization evidence for the reviewer prompt.
 *
 * The host runs questions through a dedicated service (`question.asked` /
 * `question.replied` / `question.rejected` events) that never touches the
 * permission pipeline, so these decisions are invisible to a permission-only
 * observer. This registry is the counterpart capture layer: it is
 * enrichment-only — question events never trigger, supersede, or enforce
 * anything — and it is total (malformed events are dropped, never thrown).
 *
 * Robustness rules:
 * - One logical ask = one record, keyed by the per-ask request ID. The v1 and
 *   v2 event spellings of the same ask upsert into the same entry, and a
 *   replayed reply or rejection is ignored.
 * - A reply or rejection without a matching pending ask is dropped (the
 *   question text is unknowable after the fact).
 * - Pending asks expire (TTL) so a very late reply cannot pair with a stale
 *   question from another context.
 * - Resolved dialogs are FIFO-bounded globally; readers choose how many they show.
 * - Question and answer text is redacted before storage; a credential pasted
 *   as a custom answer must never land in the registry, prompt, or audit.
 */

/** Marker recorded when the user dismisses an ask without answering. */
export const DISMISSED_ANSWER = "Dismissed by user";

const MAX_RESOLVED = 500;

type StoredDecision = Omit<AskDecision, "at" | "dialogID">;

interface ResolvedDialog {
  requestID: string;
  sessionID: string;
  at: number;
  decisions: StoredDecision[];
}

/** What the evidence assembler consumes: every retained decision in the lineage, or the newest `limit` dialogs. */
export interface AskDecisionSource {
  recentFor(sessionIDs: string[], limit?: number): AskDecision[];
}

export function askDialogs(decisions: AskDecision[]): AskDecision[][] {
  const dialogs: AskDecision[][] = [];
  for (const decision of decisions) {
    const last = dialogs.at(-1);
    if (
      decision.dialogID !== undefined &&
      last?.at(-1)?.dialogID === decision.dialogID
    ) {
      last.push(decision);
    } else {
      dialogs.push([decision]);
    }
  }
  return dialogs;
}

export class AskDecisionRegistry implements AskDecisionSource {
  private readonly pending = new PendingAsks(() => this.now());
  private readonly resolved = new Map<string, ResolvedDialog>();
  private readonly log: Logger;
  private readonly now: () => number;

  constructor(logger?: Logger, now: () => number = () => Date.now()) {
    this.log = logger ?? ((): void => {});
    this.now = now;
  }

  /**
   * Observe one raw event. Total: never throws; anything malformed or
   * unrelated is dropped silently. Must be called synchronously from the event
   * hook so registry mutations are visible to reviews started later.
   */
  observe(event: unknown): void {
    if (!isRecord(event)) return;
    switch (event.type) {
      case "question.asked":
      case "question.v2.asked":
        this.onAsked(event.properties);
        return;
      case "question.replied":
      case "question.v2.replied":
        this.onReplied(event.properties);
        return;
      case "question.rejected":
      case "question.v2.rejected":
        this.onRejected(event.properties);
        return;
      default:
        return;
    }
  }

  /**
   * Decisions visible to a review running in `sessionIDs` (the requesting
   * session plus its resolved ancestors): every retained dialog in scope (or
   * the newest `limit` dialogs), oldest first, one decision per question in
   * question order. Sibling and unrelated sessions are never visible.
   */
  recentFor(sessionIDs: string[], limit?: number): AskDecision[] {
    if (sessionIDs.length === 0 || (limit !== undefined && limit <= 0))
      return [];
    const scope = new Set(sessionIDs);
    const visible = [...this.resolved.values()]
      .filter((dialog) => scope.has(dialog.sessionID))
      .sort((a, b) => a.at - b.at);
    const selected = limit === undefined ? visible : visible.slice(-limit);
    return selected.flatMap((dialog) =>
      dialog.decisions.map((decision) => ({
        at: dialog.at,
        dialogID: dialog.requestID,
        ...decision,
      })),
    );
  }

  /** Observed-but-unresolved asks (diagnostics only). */
  pendingCount(): number {
    return this.pending.size;
  }

  /** Resolved dialogs retained (diagnostics only). */
  resolvedCount(): number {
    return this.resolved.size;
  }

  private onAsked(properties: unknown): void {
    const asked = parseAsked(properties);
    if (asked === undefined) return;
    // A late duplicate ask for an already-resolved request is a replay.
    if (this.resolved.has(asked.id)) return;
    this.pending.add(asked.id, asked.sessionID, asked.questions);
  }

  private onReplied(properties: unknown): void {
    const reply = parseReply(properties);
    if (reply === undefined) return;
    const pending = this.pending.take(reply.requestID);
    if (pending === undefined) return;
    const at = this.now();
    this.store(reply.requestID, pending.sessionID, {
      at,
      decisions: pending.questions.map((question, index) => {
        // Extra answers in a malformed reply belong to no question and are dropped.
        const answer = reply.answers[index];
        return answer === undefined
          ? { ...question, answer: UNANSWERED, noAnswer: true as const }
          : { ...question, answer };
      }),
    });
    this.log("ask decision captured", {
      requestID: reply.requestID,
      sessionID: pending.sessionID,
    });
  }

  private onRejected(properties: unknown): void {
    const target = parseReplyTarget(properties);
    if (target === undefined) return;
    const pending = this.pending.take(target.requestID);
    if (pending === undefined) return;
    const at = this.now();
    this.store(target.requestID, pending.sessionID, {
      at,
      decisions: pending.questions.map((question) => ({
        ...question,
        answer: DISMISSED_ANSWER,
        noAnswer: true as const,
      })),
    });
    this.log("ask dismissed by user", {
      requestID: target.requestID,
      sessionID: pending.sessionID,
    });
  }

  private store(
    requestID: string,
    sessionID: string,
    dialog: Omit<ResolvedDialog, "requestID" | "sessionID">,
  ): void {
    this.resolved.set(requestID, { ...dialog, requestID, sessionID });
    while (this.resolved.size > MAX_RESOLVED) {
      const oldest = this.resolved.keys().next().value;
      if (oldest === undefined) break;
      this.resolved.delete(oldest);
    }
  }
}
