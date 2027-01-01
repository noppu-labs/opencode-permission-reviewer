import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type {
  PolicyTrace,
  ReviewerConfig,
} from "../../../kernel/reviewer-config.ts";
import {
  type BrakeAsk,
  type BrakeFinding,
  brakeFinding,
} from "../../analysis/brake/brake-finding.ts";
import { globalConfigPath } from "../../config/services/loader.ts";
import { noModelReason } from "../../config/services/startup-reasons.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import { applyEscalationDisposition } from "../../decision/escalation.ts";
import { evaluatePolicy } from "../../policy/policy-engine.ts";
import {
  checkedAsk,
  deny,
  escalate,
  uncheckedAsk,
} from "./deterministic-results.ts";
import {
  PROTECTED_CONFIG_REASON,
  protectedConfigMatch,
} from "./protected-config.ts";
import { refusalEscalation } from "./review-refusal.ts";
import { gateReviewedResult } from "./review-result-gates.ts";
import { steeringBeforeReview } from "./steering-gate.ts";

export interface ReviewEnginePorts {
  collect(request: PermissionRequest): Promise<ReviewEnvelope>;
  review(envelope: ReviewEnvelope): Promise<ReviewExecutionResult>;
  refusal?(envelope: ReviewEnvelope): Promise<string | undefined>;
  active(): boolean;
  auxiliarySession(sessionID: string): boolean;
  observe(envelope: ReviewEnvelope): void;
}

/** Evaluate policy and evidence without applying a permission or publishing UI.
 *  `brake` gives the brake's finding when the caller already has it. */
export async function evaluateReview(
  request: PermissionRequest,
  config: ReviewerConfig,
  ports: ReviewEnginePorts,
  brake: () => BrakeFinding | undefined = () =>
    brakeFinding(request, config.emergencyBrake),
): Promise<ReviewExecutionResult> {
  const before = beforeCollect(request, ports, brake);
  if (before.stop) return before.result;
  const { ask } = before;
  try {
    const envelope = await ports.collect(request);
    const routed = beforeReview(envelope, config, ports, ask);
    if (routed !== undefined) return routed;
    // With an unusable global file or an invalid model, at startup or now, the
    // model in `config` may not be the user's choice, so it must not get the
    // review context. The deterministic denials and routes above still apply.
    const noModel = noModelReason(config);
    if (noModel !== undefined)
      return applyEscalationDisposition(
        {
          kind: "escalate",
          reason: `No model reviewed this request: ${noModel}`,
          decisionSource: "failure-safe",
        },
        config,
        "general",
      );
    const refusal = await ports.refusal?.(envelope);
    if (refusal !== undefined) {
      if (!ports.active()) return superseded();
      return refusalEscalation(refusal, config);
    }
    const result = await ports.review(envelope);
    if (!ports.active()) return superseded();
    return gateReviewedResult(request, config, envelope, result);
  } catch (error) {
    if (ask !== undefined) return uncheckedAsk(ask, request, config);
    throw error;
  }
}

function superseded(): ReviewExecutionResult {
  return {
    kind: "escalate",
    reason: "Request already answered manually; automatic review superseded.",
    decisionSource: "manual-superseded",
  };
}

export const REVIEWER_SESSION_REFUSAL =
  "Automatic reviewer sessions may not request additional permissions.";

type BeforeCollect =
  | { readonly stop: true; readonly result: ReviewExecutionResult }
  | { readonly stop: false; readonly ask: BrakeAsk | undefined };

/** The supersede, reviewer-session and emergency-brake checks that run before
 *  any evidence is collected. An ask finding is kept for `beforeReview`. */
function beforeCollect(
  request: PermissionRequest,
  ports: ReviewEnginePorts,
  brake: () => BrakeFinding | undefined,
): BeforeCollect {
  if (!ports.active()) return { stop: true, result: superseded() };
  if (ports.auxiliarySession(request.sessionID))
    return {
      stop: true,
      result: deny(REVIEWER_SESSION_REFUSAL, true),
    };
  const finding = brake();
  if (finding?.action === "deny")
    return { stop: true, result: deny(finding.reason, true) };
  return {
    stop: false,
    ask: finding?.action === "ask" ? finding : undefined,
  };
}

/** The preflight denial, the policy trace (observed before any route returns),
 *  the protected-config escalation, the static-analysis gate and the steering
 *  check, in that order, before the model runs. The escalation comes after the
 *  denials so a deterministic deny still denies. An ask finding waits for the
 *  preflight denial and an enforced deny route. It takes the place of a manual
 *  route and of the protected-config escalation, and names them in its
 *  question. */
function beforeReview(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  ports: ReviewEnginePorts,
  ask: BrakeAsk | undefined,
): ReviewExecutionResult | undefined {
  if (envelope.preflightDenial) return deny(envelope.preflightDenial, false);
  if (!ports.active()) return superseded();
  const trace = evaluatePolicy(
    envelope.capability,
    envelope.actor,
    config,
    config.policyRules,
  );
  envelope.policyTrace = trace;
  ports.observe(envelope);
  const routed = enforcedRoute(trace, config);
  if (routed !== undefined && (trace.finalRoute === "deny" || !ask))
    return routed;
  if (!ports.active()) return superseded();
  const match = configMatch(envelope, config);
  if (ask !== undefined)
    return checkedAsk(ask, envelope, config, [
      match === undefined ? undefined : PROTECTED_CONFIG_REASON,
      routed?.reason,
    ]);
  if (match !== undefined)
    return escalate(`${PROTECTED_CONFIG_REASON} ${match}`, config);
  // Static-analysis limits gate BEFORE the model runs: a command whose
  // structure could not be fully analyzed must not spend a review (and a
  // simulated model allow must not bypass the protection). The reviewer is
  // skipped entirely and the request escalates deterministically.
  if (envelope.parsedCommand?.analysisTruncated === true) {
    return escalate(
      "Automatic approval is blocked: the command structure exceeded the static analysis depth or expansion budget, so deterministic analysis only covered part of the action.",
      config,
    );
  }
  return steeringBeforeReview(envelope, config);
}

/** How the request may change the reviewer's own config, if it may and the
 *  check is on. */
function configMatch(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): string | undefined {
  return config.protectedConfigEscalation
    ? protectedConfigMatch(envelope.request, globalConfigPath(), {
        directories: [envelope.directory, envelope.worktree],
        parsed: envelope.parsedCommand,
        tool: envelope.requestingTool,
      })
    : undefined;
}

/** In enforce mode a deny or manual route is final; review and allow routes
 *  still go to the reviewer. */
function enforcedRoute(
  trace: PolicyTrace,
  config: ReviewerConfig,
): ReviewExecutionResult | undefined {
  if (config.enforcementMode !== "enforce") return undefined;
  if (trace.finalRoute === "deny") {
    return deny(
      `Declarative policy route: deny. ${trace.matchedRules.map((m) => m.reason).join("; ")}`,
      false,
    );
  }
  if (trace.finalRoute === "manual") {
    return escalate(
      `Declarative policy route: manual. ${trace.matchedRules.map((m) => m.reason).join("; ")}`,
      config,
    );
  }
  return undefined;
}
