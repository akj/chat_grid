import type { BuilderCatalog } from '../state/builderCatalog';
import type { NamedRegion } from '../state/gameState';
import type { Platform } from '../state/platformGeometry';

/** Attach a fixture of the public snapshot the server sends after each mutation. */
export function projectFixture<T extends Platform | NamedRegion>(entity: T, catalog: BuilderCatalog, kind: 'platform' | 'region'): T {
  const fields = structuredClone(catalog[kind]).filter((row) => row.context !== 'list' && row.context !== 'draft');
  for (const row of fields) {
    const values = entity as unknown as Record<string, string | number | boolean>;
    row.value = values[row.id] ?? row.default;
    if (row.id === 'delete') {
      row.confirmation = `Delete ${entity.name}?`;
      if (kind === 'platform') row.confirmation += ' People on it move to 0, 0, 0, or the lowest corner of the first remaining platform.';
    }
    if (kind === 'region' && row.range && row.id.startsWith('start')) row.range.max = Number(values['end' + row.id.slice(-1)]);
    if (kind === 'region' && row.range && row.id.startsWith('end')) row.range.min = Number(values['start' + row.id.slice(-1)]);
    if (kind === 'region' && row.id.startsWith('slide')) {
      const axis = row.id.slice(-1);
      row.value = values['start' + axis];
      row.displayValue = values['start' + axis] + ' to ' + values['end' + axis];
    }
  }
  const values = { ...entity };
  delete values.editor;
  return Object.assign(entity, {
    listEntry: { id: entity.id, label: `${entity.name}, ${entity.startX}, ${entity.startY} to ${entity.endX}, ${entity.endY}, elevation ${kind === 'platform' ? (entity as Platform).z : (entity as NamedRegion).floorZ}`, tooltip: `Press Enter to edit this ${kind}.` },
    editor: { revision: JSON.stringify(values), fields },
  });
}
