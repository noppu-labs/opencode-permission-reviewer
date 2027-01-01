import type { ReviewAuditRecord } from "../../modules/audit/models/audit-record.ts";
import type { ReviewUiStatus } from "../../modules/status/models/ui-protocol.ts";
import type { OpenCodeCapabilities } from "./adapter.ts";

export interface ClientResponse<T> {
  data?: T;
  error?: unknown;
}

export interface OpenCodeClientLike {
  session: {
    create(options: unknown): Promise<ClientResponse<Record<string, unknown>>>;
    messages(options: unknown): Promise<ClientResponse<unknown>>;
    prompt(options: unknown): Promise<ClientResponse<Record<string, unknown>>>;
    delete?(options: unknown): Promise<ClientResponse<unknown>>;
    abort?(options: unknown): Promise<ClientResponse<unknown>>;
    /** Fetch session metadata (parentID, title, …). Optional: the actor resolver
     *  degrades to "lineage unavailable" when the host client does not expose it. */
    get?(options: unknown): Promise<ClientResponse<unknown>>;
  };
  tool: {
    ids(options?: unknown): Promise<ClientResponse<string[]>>;
  };
  /** Host agent list, read to classify a session's stored agent. */
  app?: {
    agents?(options: unknown): Promise<ClientResponse<unknown>>;
  };
  /** Host MCP inventory, keyed by server name. The V1 host exposes
   *  `mcp.status({ query: { directory } })` and returns `{}` for a location
   *  whose config excludes MCP. Optional so narrow clients still typecheck;
   *  the reviewer guard fails closed when it is absent. */
  mcp?: {
    status(options?: unknown): Promise<ClientResponse<Record<string, unknown>>>;
  };
  /** Host provider settings, read per directory. Optional: a host without them
   *  yields no credentials. */
  config?: {
    providers?(options: unknown): Promise<ClientResponse<unknown>>;
    get?(options: unknown): Promise<ClientResponse<unknown>>;
  };
}

export interface RuntimeContext {
  hostVersion?: string;
  client: OpenCodeClientLike;
  /** What the plugin learned about the host client at startup (probe result).
   *  Surfaced to diagnostics and available to any future adapter consumer. */
  capabilities: OpenCodeCapabilities;
  permissionReply(options: unknown): Promise<ClientResponse<unknown>>;
  publishUiStatus?(status: ReviewUiStatus): Promise<ClientResponse<unknown>>;
  writeAudit?(record: ReviewAuditRecord): Promise<void>;
  directory: string;
  worktree: string;
  /** Where reviewer sessions run when isolation is available: a directory
   *  without project instructions or project config. Production resolves the
   *  shared data directory; tests inject a scratch path so they never touch
   *  the developer's HOME. */
  reviewerDirectoryBase?: string;
}
