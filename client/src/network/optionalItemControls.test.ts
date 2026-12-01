import { expect, it } from 'vitest';
import { incomingMessageSchema } from './protocol';

it('skips an unfamiliar control while still validating known fields and world state', () => {
  const catalog = {
    type: 'widget', editableProperties: ['title', 'tint'],
    propertyMetadata: { title: { valueType: 'text' }, tint: { valueType: 'gradient', options: { stops: 4 } } },
  };
  const welcome = {
    type: 'welcome', id: 'me', users: [],
    player: { id: 'me', nickname: 'A', x: 0, y: 0, z: 0, facingDeg: 0, acousticZoneId: 'floor:0' },
    uiDefinitions: { itemTypeOrder: ['widget'], itemTypes: [catalog] },
  };
  const result = incomingMessageSchema.parse(welcome);
  if (result.type !== 'welcome') throw new Error('Expected welcome');
  expect(result.uiDefinitions?.itemTypes[0].editableProperties).toEqual(['title']);
  expect(result.uiDefinitions?.itemTypes[0].propertyMetadata).toEqual({ title: { valueType: 'text' } });
  expect(incomingMessageSchema.safeParse({ ...welcome, player: null }).success).toBe(false);
  catalog.propertyMetadata.tint.valueType = 'list';
  expect(incomingMessageSchema.safeParse(welcome).success).toBe(false);
});

it('keeps joining when a future optional builder control contains a structured value', () => {
  const known = { id: 'name', label: 'Name', tooltip: '', valueType: 'text', value: 'Bridge' };
  const welcome = {
    type: 'welcome', id: 'me', users: [],
    player: { id: 'me', nickname: 'A', x: 0, y: 0, z: 0, facingDeg: 0, acousticZoneId: 'floor:0' },
    uiDefinitions: { itemTypes: [], itemTypeOrder: [], builderCatalog: { platform: [
      known, { id: 'gradient', valueType: 'gradient', value: { colors: [] }, options: { stops: 4 } },
    ] } },
  };
  const result = incomingMessageSchema.parse(welcome);
  if (result.type !== 'welcome') throw new Error('Expected welcome');
  expect(result.uiDefinitions?.builderCatalog?.platform).toEqual([known]);
  expect(incomingMessageSchema.safeParse({ ...welcome, player: null }).success).toBe(false);
});
