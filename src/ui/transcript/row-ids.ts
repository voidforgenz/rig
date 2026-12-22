/** Row ids, and the keys of the rows a click opens. */

/** A group's entry in `openRows`; its first tool's own key opens that tool's body. */
export function groupRowKey(key: string): string {
  return `group:${key}`;
}

/** `keys` with `key` added, or taken out when it was there: a click on a row. */
export function toggled(keys: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(keys);
  if (!next.delete(key)) next.add(key);
  return next;
}

/** The id of an item's row, for `scrollChildIntoView` (risk and health flags jump to it). */
export function rowId(key: string): string {
  return `row:${key}`;
}
