// Recognizes the redirection operator, if any, that starts at a position in a token.

import { operatorChars, type ShellToken } from "./shell-token.ts";

/** The operators in match order, longest first, so `&>>` is never read as
 *  `&>`. */
const REDIRECTION_OPERATORS = [
  "&>>",
  "<<<",
  "<<-",
  "&>",
  ">>",
  ">|",
  ">&",
  "<<",
  "<&",
  "<>",
  ">",
  "<",
] as const;

const MAX_OPERATOR_LENGTH = Math.max(
  ...REDIRECTION_OPERATORS.map((operator) => operator.length),
);

/** A quoted character or a substitution's text ends the run: an operator is
 *  never read across it. The cap keeps the scan of a long word linear. */
function liveRun(token: ShellToken, inert: boolean[], index: number): string {
  let end = index;
  while (
    end < token.value.length &&
    end < index + MAX_OPERATOR_LENGTH &&
    !inert[end]
  )
    end += 1;
  return token.value.slice(index, end);
}

function redirectionOperatorAt(
  token: ShellToken,
  inert: boolean[],
  index: number,
): string | undefined {
  const run = liveRun(token, inert, index);
  return REDIRECTION_OPERATORS.find((operator) => run.startsWith(operator));
}

/** An operator and where it starts in the token's value. */
export interface FoundOperator {
  index: number;
  operator: string;
}

/** Every redirection operator of the token, left to right. After an operator
 *  the scan resumes past it, so the list is the one a search from each
 *  operator's end would find. */
export function redirectionsIn(token: ShellToken): FoundOperator[] {
  const inert = operatorChars(token);
  const found: FoundOperator[] = [];
  let index = 0;
  while (index < token.value.length) {
    const operator = redirectionOperatorAt(token, inert, index);
    if (operator === undefined) {
      index += 1;
    } else {
      found.push({ index, operator });
      index += operator.length;
    }
  }
  return found;
}
