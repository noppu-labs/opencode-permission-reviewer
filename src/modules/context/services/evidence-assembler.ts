import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { withTimeout } from "../../../utils/with-timeout.ts";
import type { StartDirectory } from "../../analysis/walk/command-directories.ts";
import {
  startDirectoryFor,
  WORKDIR_LOOKUP_TIMEOUT_REASON,
} from "../../evidence/files/shell-workdir.ts";
import { GitEvidenceProvider } from "../../evidence/providers/git-provider.ts";
import { LocalScriptEvidenceProvider } from "../../evidence/providers/local-script-provider.ts";
import { PackageScriptEvidenceProvider } from "../../evidence/providers/package-script-provider.ts";
import type { EvidenceProvider } from "../../evidence/providers/provider.ts";
import { SshEvidenceProvider } from "../../evidence/providers/ssh-provider.ts";
import { parseVerifiedSshScriptCommand } from "../../evidence/ssh/verified-ssh-command.ts";
import type { ScriptAnalysisRegistry } from "../../evidence/ssh/verified-ssh-script.ts";
import type { ReviewEnvelope } from "../models/review-envelope.ts";
import type { ContextReader } from "../ports.ts";
import { resolveActorContext } from "./actor-resolver.ts";
import type { AskDecisionSource } from "./ask-decisions.ts";
import {
  analyzeBashCommand,
  collectVerifiedScript,
} from "./command-evidence.ts";
import { envelopeFrom } from "./evidence-envelope.ts";
import {
  collectFragments,
  readTranscripts,
  transcriptMessages,
} from "./evidence-sources.ts";
import { requestingCall, withCallWorkdir } from "./requesting-call.ts";

export interface EvidenceAssemblyContext {
  reader: ContextReader;
  directory: string;
  worktree: string;
  config: ReviewerConfig;
  /** Live ask-decision capture, when enabled. Enrichment-only. */
  askDecisions?: AskDecisionSource;
  scriptRegistry?: ScriptAnalysisRegistry;
}

/**
 * Fetch the session transcript and run every evidence provider concurrently,
 * then fold the fragments into a single {@link ReviewEnvelope}. This is the
 * only place that decides which evidence text reaches the reviewer prompt and
 * which ssh audit summary reaches the audit record. On V1 the request does
 * not state the shell workdir, so it is read from the requesting tool call
 * and carried on the request every later step (actor, start, providers,
 * envelope) sees.
 */
export async function assembleEvidence(
  asked: PermissionRequest,
  providers: EvidenceProvider[],
  ctx: EvidenceAssemblyContext,
): Promise<ReviewEnvelope> {
  const contextStart = performance.now();
  const { reader } = ctx;
  // A transcript fetch that never settles would leave the review pending
  // forever; bound it well above any realistic fetch time.
  const responses = await withTimeout(
    readTranscripts(reader, asked, ctx),
    Math.min(ctx.config.timeoutMs, 15_000),
  );
  const { messages, intentMessages } = transcriptMessages(responses);
  const request = withCallWorkdir(asked, requestingCall(asked, messages));

  // Resolve actor/lineage/intent. The resolver is resilient — it never throws,
  // degrading to "unknown" — so this cannot block a review.
  const actor = await resolveActorContext(
    request,
    messages,
    reader,
    ctx.directory,
    ctx.config,
    intentMessages,
  );
  // Where the shell command starts, computed once for the verified script and every provider.
  const start = await withTimeout(
    startDirectoryFor(request, ctx.directory),
    Math.min(ctx.config.timeoutMs, 20_000),
  ).catch(
    (): StartDirectory => ({
      directory: undefined,
      reason: WORKDIR_LOOKUP_TIMEOUT_REASON,
    }),
  );
  const verifiedCommand = parseVerifiedSshScriptCommand(request);
  const verifiedScript = verifiedCommand
    ? await collectVerifiedScript(verifiedCommand, request, actor, ctx, start)
    : undefined;
  const { parsed, capability } = analyzeBashCommand(request, ctx);

  const contextMs = performance.now() - contextStart;

  const enrichmentStart = performance.now();
  // The provider phase has per-call bounds (git timeouts, bounded reads) but
  // no global one of its own; a provider that hangs despite them (e.g. a
  // blocking filesystem edge case) must not leave the review pending forever.
  // On timeout the whole assembly fails into the fail-safe escalation path.
  const fragments = await withTimeout(
    collectFragments(request, providers, verifiedScript, ctx, start),
    Math.min(ctx.config.timeoutMs, 20_000),
  );
  const enrichmentMs = performance.now() - enrichmentStart;

  return envelopeFrom({
    request,
    ctx,
    messages,
    intentMessages,
    actor,
    verifiedScript,
    parsed,
    capability,
    fragments,
    timings: { contextMs, enrichmentMs },
  });
}

/** The default evidence bundle used when callers do not inject their own. */
export function defaultEvidenceProviders(): EvidenceProvider[] {
  return [
    new SshEvidenceProvider(),
    new LocalScriptEvidenceProvider(),
    new PackageScriptEvidenceProvider(),
    new GitEvidenceProvider(),
  ];
}
