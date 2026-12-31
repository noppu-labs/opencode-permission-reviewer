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
];

interface MatchedRoute {
  readonly method: string;
  readonly kind: SteeringKind;
  readonly sessionID: string;
}

export function matchRoute(resource: string): MatchedRoute | undefined {
  const space = resource.indexOf(" ");
  if (space < 0) return undefined;
  const method = resource.slice(0, space);
  const path = resource.slice(space + 1);
  for (const route of STEERING_ROUTES) {
    if (route.method !== method) continue;
    const sessionID = route.path.exec(path)?.[1];
    if (sessionID !== undefined) {
      return { method, kind: route.kind, sessionID };
    }
  }
  return undefined;
}
