// Another plugin's message placed behind our reason.
import { boundedText } from "./ui-status-extras.ts";

export const PLUGIN_MESSAGE_PREFIX = " Message from another plugin: ";

/** The default `maxReason` leaves room for the message under the 2,000 characters an
 *  audit reason keeps. Without a message, the reason is not bounded here. */
export function joinPluginMessage(
  reason: string,
  message: string | undefined,
  maxReason = 1_600,
): string {
  return message === undefined
    ? reason
    : `${boundedText(reason, maxReason)}${PLUGIN_MESSAGE_PREFIX}${message}`;
}
