/** Compare grid-generated ASCII builder sort keys without applying local collation. */
export function compareBuilderSortKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
