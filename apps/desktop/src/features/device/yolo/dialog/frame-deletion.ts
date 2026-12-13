/** Keep the current frame after deletion; choose the nearest surviving neighbour only if needed. */
export function cursorAfterFrameDeletion(
  before: readonly number[], after: readonly number[], cursor: number,
): number {
  if (!after.length) return 0;
  const current = before[cursor];
  if (current === undefined) return Math.min(cursor, after.length - 1);
  const retained = after.indexOf(current);
  if (retained >= 0) return retained;
  const next = after.findIndex((index) => index > current);
  return next >= 0 ? next : after.length - 1;
}
