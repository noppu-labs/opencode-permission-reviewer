import type { SteeringKind } from "../../../kernel/session-steering.ts";

interface SteeringRoute {
  readonly method: string;
  readonly path: RegExp;
  readonly kind: SteeringKind;
}

const STEERING_ROUTES: ReadonlyArray<SteeringRoute> = [
  {
    method: "POST",
    path: /^\/api\/session\/([^/]+)\/model$/,
    kind: "model",
  },
  {
    method: "POST",
    path: /^\/api\/session\/([^/]+)\/agent$/,
    kind: "agent",
  },
  {
    method: "POST",
    path: /^\/api\/session\/([^/]+)\/prompt$/,
    kind: "prompt",
  },
  {
    method: "POST",
    path: /^\/api\/session\/([^/]+)\/command$/,
    kind: "command",
  },
  {
    method: "POST",
    path: /^\/api\/session\/([^/]+)\/synthetic$/,
    kind: "synthetic",
  },
  {
    method: "POST",
    path: /^\/api\/session\/([^/]+)\/form\/[^/]+\/reply$/,
    kind: "form-reply",
  },
  {
    method: "PATCH",
    path: /^\/api\/session\/([^/]+)$/,
    kind: "update",
  },
  {
    method: "DELETE",
    path: /^\/api\/session\/([^/]+)$/,
    kind: "delete",
  },
  {
    method: "PATCH",
    path: /^\/api\/session\/([^/]+)\/inbox\/[^/]+$/,
    kind: "inbox-update",
  },
  {
    method: "DELETE",
    path: /^\/api\/session\/([^/]+)\/inbox\/[^/]+$/,
    kind: "inbox-delete",
  },
  {
    method: "POST",
    path: /^\/api\/session$/,
    kind: "child",
  },
  {
    method: "POST",
    path: /^\/api\/experimental\/automation$/,
    kind: "automation",
  },
  {
    method: "PATCH",
    path: /^\/api\/experimental\/automation\/[^/]+$/,
    kind: "automation-update",
  },
  {
    method: "POST",
    path: /^\/api\/experimental\/automation\/[^/]+\/run$/,
    kind: "automation-run",
  },
  {
    method: "POST",
    path: /^\/api\/experimental\/automation\/[^/]+\/resume$/,
    kind: "automation-run",
  },
];

export interface MatchedRoute {
  readonly method: string;
  readonly kind: SteeringKind;
  readonly sessionID: string | undefined;
}

/** Any other write at or below the automation path counts as a change of an
 *  automation. A pause does not count as a change here, and neither does a
 *  DELETE. */
const AUTOMATION_WRITE =
  /^(?:POST|PUT|PATCH) \/api\/experimental\/automation(?:\/.*)?$/;
const AUTOMATION_PAUSE = /^POST \/api\/experimental\/automation\/[^/]+\/pause$/;

export function matchRoute(resource: string): MatchedRoute | undefined {
  const space = resource.indexOf(" ");
  if (space < 0) return undefined;
  const method = resource.slice(0, space);
  const path = resource.slice(space + 1);
  for (const route of STEERING_ROUTES) {
    if (route.method !== method) continue;
    const match = route.path.exec(path);
    if (match !== null) {
      return { method, kind: route.kind, sessionID: match[1] };
    }
  }
  return AUTOMATION_WRITE.test(resource) && !AUTOMATION_PAUSE.test(resource)
    ? { method, kind: "automation-update", sessionID: undefined }
    : undefined;
}
