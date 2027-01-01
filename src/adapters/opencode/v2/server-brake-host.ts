import { satisfies } from "semver";
import type { Context } from "./server-state.ts";

/** Whether `ctx` can raise the brake's own question, or ours about another
 *  plugin's. Clients of older hosts answer a `required` request by themselves,
 *  so the function alone is not enough. */
export function canAskBrake(ctx: Context): boolean {
  return (
    satisfies(ctx.app.version, ">=2.4.4") &&
    typeof ctx.permission.assert === "function"
  );
}
