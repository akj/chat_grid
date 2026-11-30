import { describe, expect, it } from 'vitest';
import catalog from './mainCommands.json';
import { getAvailableMainModeCommands, type MainModeCommandAvailabilityContext } from './mainModeCommands';

const empty: MainModeCommandAvailabilityContext = {
  voiceSendAllowed: false, mainHelpAvailable: false, hasAdminActions: false,
  hasWorldBuilder: false, itemTypeCount: 0, visibleItemCount: 0, userCount: 0,
  chatMessageCount: 0, hasCarriedItem: false, squareItemCount: 0,
  usableItemCount: 0, nearbyDoorCount: 0, nearbyKeypad: false,
  manageableItemCount: 0, hasEditableItemTarget: false, hasInspectableItemTarget: false,
};
const ids = (context: MainModeCommandAvailabilityContext) => getAvailableMainModeCommands(context).map((entry) => entry.id);

describe('shared main command catalog', () => {
  it('keeps permission-dependent actions hidden without targets or grants', () => {
    expect(ids(empty)).not.toContain('addItem');
    expect(ids(empty)).not.toContain('editItem');
    expect(ids(empty)).not.toContain('openWorldBuilder');
    expect(ids(empty)).toContain('speakCoordinates');
    expect(ids({ ...empty, itemTypeCount: 1 })).toContain('addItem');
  });

  it('preserves alternative door, keypad and held-item availability', () => {
    expect(ids({ ...empty, nearbyDoorCount: 1 })).toContain('useItem');
    expect(ids({ ...empty, nearbyKeypad: true })).toContain('secondaryUseItem');
    expect(ids({ ...empty, hasCarriedItem: true })).toContain('pickupDropItem');
    expect(ids({ ...empty, squareItemCount: 1 })).toContain('pickupDropItem');
  });

  it('has unique IDs and only existing context flags', () => {
    expect(new Set(catalog.map((entry) => entry.id)).size).toBe(catalog.length);
    for (const entry of catalog) {
      for (const flag of entry.whenAny) expect(empty).toHaveProperty(flag);
    }
  });
});
