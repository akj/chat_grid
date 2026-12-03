import type { BuilderCatalog, BuilderField } from '../state/builderCatalog';

/** Return whether the server explicitly projected a builder category for this session. */
export function builderCategoryPresent(catalog: BuilderCatalog, kind: string): boolean {
  return (catalog.root ?? []).some((entry) => entry.id === kind);
}

/** Return server-ordered actions/fields appropriate to one builder screen. */
export function builderRows(catalog: BuilderCatalog, kind: string, context: 'list' | 'draft' | 'existing'): BuilderField[] {
  return (catalog[kind] ?? []).filter((field) => field.context === context
    || (context !== 'list' && field.context === undefined));
}

/** Look up canonical metadata without supplying a second set of client defaults. */
export function builderField(catalog: BuilderCatalog, kind: string, id: string): BuilderField | undefined {
  return catalog[kind]?.find((field) => field.id === id);
}
