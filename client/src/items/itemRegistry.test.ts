import { afterEach, describe, expect, it } from 'vitest';
import type { WorldItem } from '../state/gameState';
import { createItemPropertyPresentation } from './itemPropertyPresentation';
import { applyServerItemUiDefinitions, getEditableItemPropertyKeys, getInspectItemPropertyKeys } from './itemRegistry';
import projection from './fixtures/item-fields.json';

describe('server item fields', () => {
  afterEach(() => applyServerItemUiDefinitions(undefined));

  it('uses the projected order and displays despite conflicting local values and visibility metadata', () => {
    applyServerItemUiDefinitions({ itemTypes: [{
      type: 'widget', editableProperties: ['title', 'width'],
      propertyMetadata: { width: { valueType: 'number', visibleWhen: { enabled: true } } },
    }] });
    const item: WorldItem = {
      id: 'item', type: 'widget', title: 'Old', x: 0, y: 0, z: 0,
      version: 1, createdAt: 1, updatedAt: 1, createdBy: 'owner', updatedBy: 'owner',
      params: { width: 99, enabled: false, unprojected: 'private' }, capabilities: [], occupiedOffsets: [],
      ...projection,
    };
    expect(getEditableItemPropertyKeys(item)).toEqual(['width', 'title']);
    expect(getInspectItemPropertyKeys(item)).toEqual(['width', 'title', 'type']);
    const presentation = createItemPropertyPresentation();
    expect(presentation.getItemPropertyValue(item, 'title')).toBe('Canonical');
    expect(presentation.getItemPropertyValue(item, 'width')).toBe('3');
    expect(getEditableItemPropertyKeys({ ...item, editorFields: [] })).toEqual([]);
    expect(getInspectItemPropertyKeys({ ...item, inspectFields: [] })).toEqual([]);
    expect(getEditableItemPropertyKeys({ ...item, editorFields: undefined })).toEqual([]);
  });
});
