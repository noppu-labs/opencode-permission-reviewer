// Intent extraction: bounded parent/root message fetches and the direct, delegated and local intent blocks.

import type {
  IntentBlock,
  IntentContext,
  SessionLineage,
} from "../../../kernel/actor-context-types.ts";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { withTimeout } from "../../../utils/with-timeout.ts";
import type { MessageWithParts } from "../models/message.ts";
import type { ContextReader } from "../ports.ts";
import { extractDelegatedTasks } from "./delegated-tasks.ts";
import {
  intentCompleteness,
  intentReasons,
  latestAuthorization,
} from "./intent-assessment.ts";
import { normalizeMessages } from "./prompt/context.ts";
import {
  humanIntentBlocks,
  localIntentBlocks,
} from "./session-intent-blocks.ts";
import { METADATA_TIMEOUT_MS } from "./session-lineage.ts";

/** How far back the parent is searched for this session's task. It is the first
 *  window of the OpenCode 1 reader, so the task and the user's words share a read. */
const DELEGATION_MESSAGES = 200;

// --- parent/root message fetch for intent extraction ------------------------

async function fetchMessagesBounded(
  read: () => Promise<unknown>,
): Promise<MessageWithParts[]> {
  try {
    const response = await withTimeout(read(), METADATA_TIMEOUT_MS);
    return normalizeMessages(response);
  } catch {
    return [];
  }
}

export async function resolveIntent(
  request: PermissionRequest,
  currentMessages: MessageWithParts[],
  lineage: SessionLineage,
  reader: ContextReader,
  directory: string,
  config: ReviewerConfig,
): Promise<IntentContext> {
  // One source rule for every intent section: a session created by a parent
  // agent (delegated) has NO human-authored user messages — the initial
  // briefing and every `task_id` follow-up all come from the orchestrating
  // agent. They remain visible as local-session context labeled `assistant`
  // but can never surface as human authorization.
  const currentDelegated = lineage.origin !== "human-root";
  const localSessionIntent = localIntentBlocks(
    request,
    currentMessages,
    lineage,
    currentDelegated,
  );
  const directUserIntent: IntentBlock[] = currentDelegated
    ? []
    : localSessionIntent;
  const delegatedTask: IntentBlock[] = [];
  let allNamed = false;
  const limit = Math.max(config.intentMessages, 4);
  const readUserMessages = (sessionID: string): Promise<MessageWithParts[]> =>
    fetchMessagesBounded(
      () =>
        reader.intentMessages?.(sessionID, directory, limit) ??
        reader.messages(sessionID, directory, limit),
    );

  // Immediate parent: delegation that created/instructed this session. The
  // parent's own user messages are human intent only when the parent is
  // itself a top-level session (no grandparent).
  const parent = lineage.nodes[1];
  if (parent) {
    const [parentMessages, parentIntent] = await Promise.all([
      fetchMessagesBounded(
        () =>
          reader.delegationMessages?.(
            parent.sessionID,
            directory,
            DELEGATION_MESSAGES,
          ) ??
          reader.messages(parent.sessionID, directory, DELEGATION_MESSAGES),
      ),
      readUserMessages(parent.sessionID),
    ]);
    const tasks = extractDelegatedTasks(
      parentMessages,
      parent.sessionID,
      request.sessionID,
      reader.delegationMessages === undefined ? limit : 0,
    );
    delegatedTask.push(...tasks.blocks);
    allNamed = tasks.allNamed;
    directUserIntent.push(...humanIntentBlocks(parentIntent, parent));
  }

  // Root session (if distinct from parent AND from the current session whose
  // messages we already hold): authoritative user intent.
  const root = lineage.nodes[lineage.nodes.length - 1];
  if (root && root !== parent && root.sessionID !== request.sessionID) {
    const rootMessages = await readUserMessages(root.sessionID);
    directUserIntent.push(...humanIntentBlocks(rootMessages, root));
  }

  const latestExplicitAuthorization = latestAuthorization(directUserIntent);
  const reasons = intentReasons(
    lineage,
    delegatedTask,
    directUserIntent,
    currentDelegated,
  );
  const completeness = intentCompleteness(
    directUserIntent,
    delegatedTask,
    localSessionIntent,
    currentDelegated,
  );

  return {
    directUserIntent,
    delegatedTask,
    localSessionIntent,
    conflictingInstructions: [],
    ...(latestExplicitAuthorization === undefined
      ? {}
      : { latestExplicitAuthorization }),
    completeness,
    ...(reasons.length === 0 ? {} : { reasons }),
    ...namedTasks(delegatedTask, allNamed),
  };
}

function namedTasks(
  delegatedTask: IntentBlock[],
  allNamed: boolean,
): Pick<IntentContext, "delegatedTasksNameSession"> {
  if (delegatedTask.length >= 2 && allNamed)
    return { delegatedTasksNameSession: true };
  return {};
}
