import { asObjectLike } from "../utils/is-record.ts";

const STATUS_TIMEOUT_MS = 2000;

interface StatusRpc {
  status(
    input: Record<string, never>,
    options: { location: { directory: string }; signal: AbortSignal },
  ): Promise<unknown>;
}

/** One field of the server's status for `directory`: `pick` maps the status
 *  object to a value, or to undefined for a server that predates the field.
 *  Undefined without a directory and on any error or timeout. */
export async function readStatusField<T>(
  rpc: StatusRpc,
  directory: string | undefined,
  pick: (status: object) => T | undefined,
): Promise<T | undefined> {
  if (!directory) return undefined;
  try {
    const status = asObjectLike(
      await rpc.status(
        {},
        {
          location: { directory },
          signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
        },
      ),
    );
    return status ? pick(status) : undefined;
  } catch {
    return undefined;
  }
}
