// A fake V2 host that activates the reviewer's isolated location the way the
// real host does: the first plugin inventory call runs the bootstrap plugin the
// location wrote, and every call reports it active.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Plugin } from "@opencode/plugin";
import type { V2HostApi } from "../../src/adapters/opencode/v2/host-api.ts";

export type Context = Parameters<Plugin.Plugin["setup"]>[0];

function bootstrapContext(directory: string): Context {
  return {
    location: { directory },
    mcp: {
      transform: async (
        callback: (editor: {
          list(): [string, unknown][];
          remove(name: string): void;
        }) => void,
      ) => {
        callback({ list: () => [], remove: (_name: string) => {} });
        return async (): Promise<void> => {};
      },
    },
  } as unknown as Context;
}

export interface ProviderGetInput {
  location?: { directory?: string };
}

/** `provider.get` answers through `answer`; `directories` records each
 *  location the plugin inventory was asked about. */
export function activatingHost(answer: (input: ProviderGetInput) => unknown): {
  client: V2HostApi;
  directories: string[];
} {
  const directories: string[] = [];
  let activated = false;
  const client = {
    mcp: { list: async () => ({ data: [] }) },
    provider: { get: async (input: ProviderGetInput) => answer(input) },
    plugin: {
      list: async (input?: ProviderGetInput) => {
        const directory = input?.location?.directory ?? "";
        directories.push(directory);
        if (!activated) {
          activated = true;
          const module = await import(
            pathToFileURL(join(directory, "index.js")).href
          );
          await module.default.setup(bootstrapContext(directory));
        }
        return {
          location: { directory },
          data: [
            {
              source: { type: "local", path: join(directory, "index.js") },
              state: { status: "active" },
            },
          ],
        };
      },
    },
  } as unknown as V2HostApi;
  return { client, directories };
}
