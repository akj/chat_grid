import type { BuilderCatalog, BuilderField, BuilderListEntry } from '../state/builderCatalog';

/** Display the grid's description while retaining the entity's target identity. */
export function builderListEntry(entity: { id: string; listEntry?: BuilderListEntry | null }): BuilderListEntry {
  return { ...entity.listEntry, id: entity.id, label: entity.listEntry?.label ?? entity.id };
}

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
