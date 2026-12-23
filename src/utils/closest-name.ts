/** A longer name is never compared. */
export const MAX_NAME_CHARS = 50;

type Row = readonly number[];

/** The row for `a[row - 1]`, from the one or two rows above it. */
function nextRow(
  a: string,
  b: string,
  row: number,
  above: Row,
  twoAbove: Row,
): Row {
  const current = [row];
  for (let column = 1; column <= b.length; column++) {
    const same = a[row - 1] === b[column - 1];
    const swapped =
      a[row - 1] === b[column - 2] && a[row - 2] === b[column - 1];
    current[column] = Math.min(
      (above[column] ?? 0) + 1,
      (current[column - 1] ?? 0) + 1,
      (above[column - 1] ?? 0) + (same ? 0 : 1),
      swapped ? (twoAbove[column - 2] ?? 0) + 1 : Infinity,
    );
  }
  return current;
}

/** Edits that turn `a` into `b`, where an insertion, a deletion, a substitution
 *  and a swap of two neighbours each count as one. */
function editDistance(a: string, b: string): number {
  let twoAbove: Row = [];
  let above: Row = Array.from({ length: b.length + 1 }, (_, column) => column);
  for (let row = 1; row <= a.length; row++) {
    const current = nextRow(a, b, row, above, twoAbove);
    twoAbove = above;
    above = current;
  }
  return above[b.length] ?? 0;
}

/** The one of `known` that `name` most likely misspells, ignoring case:
 *  undefined when none is near enough or two are equally near. */
export function closestName(
  name: string,
  known: readonly string[],
): string | undefined {
  if (name.length > MAX_NAME_CHARS) return;
  const limit = Math.min(2, Math.floor(name.length / 3));
  const [first, second] = known
    .map((candidate) => ({
      candidate,
      edits: editDistance(name.toLowerCase(), candidate.toLowerCase()),
    }))
    .filter(({ edits }) => edits <= limit)
    .sort((a, b) => a.edits - b.edits);
  return first?.edits === second?.edits ? undefined : first?.candidate;
}
