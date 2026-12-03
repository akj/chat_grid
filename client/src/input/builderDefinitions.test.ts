import { describe, expect, it } from 'vitest';
import presentation from './builderPresentation.fixture.json';
import { builderListEntry } from './builderDefinitions';

describe('server builder list presentation', () => {
  it('keeps the server label and help for each entity and its embedded doors', () => {
    for (const example of presentation) {
      expect(builderListEntry({ ...example.entity, listEntry: example.listEntry })).toEqual(example.listEntry);
      if (example.doorEntry) {
        const door = example.entity.doors![0];
        expect(builderListEntry({ ...door, listEntry: example.doorEntry })).toEqual(example.doorEntry);
      }
    }
  });

  it('uses changed server wording without rebuilding it from cached geometry', () => {
    const example = presentation[0];
    const changed = { ...example.listEntry, label: 'Grid description', tooltip: 'Grid help' };
    expect(builderListEntry({ ...example.entity, listEntry: changed })).toEqual(changed);
  });
});
