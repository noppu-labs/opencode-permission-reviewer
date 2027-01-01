import type {
  McpListInput,
  ModelListInput,
  PluginListInput,
  ProviderGetInput,
  SessionContextInput,
  SessionCreateInput,
  SessionGetInput,
  SessionInterruptInput,
  SessionPromptInput,
  SessionRemoveInput,
  SessionWaitInput,
} from "@opencode/client";
import type { Plugin } from "@opencode/plugin";
import type { V2HostApi } from "./host-api.ts";
import { isolatedContext } from "./isolated-contexts.ts";
import { withAbort } from "./with-abort.ts";

type Context = Parameters<Plugin.Plugin["setup"]>[0];
type CallOptions = { signal?: AbortSignal };

// Some supported OpenCode versions ignore a call's signal, so the race has to end the wait.
const bounded =
  <Input, Output>(
    call: (input: Input, options?: CallOptions) => Promise<Output>,
  ) =>
  (input: Input, options?: CallOptions): Promise<Output> => {
    const signal = options?.signal;
    const pending = call(input, options);
    return signal ? withAbort(pending, signal) : pending;
  };

/** A V2 host backed by this plugin's context. Model and plugin inventories
 *  come from the isolated location's own context, since the plugin context
 *  lists them only for its own location. */
export function createInProcessHost(ctx: Context): V2HostApi {
  return {
    session: {
      create: bounded((input?: SessionCreateInput, options?: CallOptions) =>
        ctx.session.create(input, options),
      ),
      get: bounded((input: SessionGetInput, options?: CallOptions) =>
        ctx.session.get(input, options),
      ),
      context: bounded((input: SessionContextInput, options?: CallOptions) =>
        ctx.session.context(input, options),
      ),
      prompt: bounded((input: SessionPromptInput, options?: CallOptions) =>
        ctx.session.prompt(input, options),
      ),
      wait: bounded((input: SessionWaitInput, options?: CallOptions) =>
        ctx.session.wait(input, options),
      ),
      interrupt: bounded((input: SessionInterruptInput) =>
        ctx.session.interrupt(input),
      ),
      // A removal must finish even when nobody waits for it.
      remove: bounded((input: SessionRemoveInput) => ctx.session.remove(input)),
    },
    mcp: {
      list: bounded((input?: McpListInput, options?: CallOptions) =>
        ctx.mcp.list(input, options),
      ),
    },
    model: {
      list: bounded(async (input?: ModelListInput) => {
        if (!input?.location?.directory)
          throw new Error("Reviewer host call requires the isolated location");
        const isolated = isolatedContext(input.location.directory);
        if (!isolated)
          throw new Error("Reviewer isolated location is not active");
        return isolated.model.list();
      }),
    },
    provider: {
      get: bounded(async (input: ProviderGetInput) => {
        if (!input.location?.directory)
          throw new Error("Reviewer host call requires the isolated location");
        const isolated = isolatedContext(input.location.directory);
        if (!isolated)
          throw new Error("Reviewer isolated location is not active");
        return isolated.provider.get({ providerID: input.providerID });
      }),
    },
    plugin: {
      list: bounded(async (input?: PluginListInput) => {
        if (!input?.location?.directory)
          throw new Error("Reviewer host call requires the isolated location");
        const isolated = isolatedContext(input.location.directory);
        if (!isolated)
          return { location: { directory: ctx.location.directory }, data: [] };
        return isolated.plugin.list();
      }),
    },
  };
}
