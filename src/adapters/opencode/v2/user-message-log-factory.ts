import { hasExplicitHost } from "./connection.ts";
import { isReviewerLocation } from "./isolated-location.ts";
import {
  UserMessageLog,
  type UserMessageLogOptions,
} from "./user-message-log.ts";

/** The log of a plugin location, or `undefined` where no review reads one: an
 *  explicit host lists the messages itself, and no user writes in a reviewer
 *  location. */
export function createUserMessageLog(
  options: UserMessageLogOptions,
): UserMessageLog | undefined {
  return hasExplicitHost() || isReviewerLocation(options.directory)
    ? undefined
    : new UserMessageLog(options);
}
