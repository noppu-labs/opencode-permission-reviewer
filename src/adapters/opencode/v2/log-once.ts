import type { Logger } from "../../../utils/logger.ts";

export type ReportOnce = (message: string, error?: unknown) => void;

/** Logs each message once, with the kind of the error only: its text can hold
 *  what the user wrote. */
export function logOnce(log: Logger): ReportOnce {
  const logged = new Set<string>();
  return (message: string, error?: unknown): void => {
    if (logged.has(message)) return;
    logged.add(message);
    const kind = error instanceof Error ? error.name : typeof error;
    log(message, error === undefined ? undefined : kind);
  };
}
