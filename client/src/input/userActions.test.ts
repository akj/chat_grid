import { describe, expect, it, vi } from 'vitest';
import { getUserActions } from './userActions';
import { formatCommandMenuLabel } from './commandTypes';
import actions from './userActions.fixture.json';

describe('personal voice action', () => {
  const alex = { id: 'a', nickname: 'Alex', x: 0, y: 0, z: 0, facingDeg: 0, acousticZoneId: 'floor:0' };
  const menu = { actions, teleport: vi.fn(), sendPrivateMessage: vi.fn() };

  it('keeps the chosen action and announces the current nickname', () => {
    const getPeer = vi.fn().mockReturnValue(alex);
    const isMuted = vi.fn().mockReturnValue(false);
    const toggleMute = vi.fn();
    const announce = vi.fn();
    const deps = { ...menu, getPeer, isMuted, toggleMute, announce };
    const rows = getUserActions(alex.id, deps);
    expect(rows.map((row) => row.id)).toEqual(['message', 'mute', 'teleport']);
    const action = rows[1];
    expect(formatCommandMenuLabel(action)).toBe('Mute voice for me');
    getPeer.mockReturnValue({ ...alex, nickname: 'Alexandra' });
    action.run();
    expect(announce).toHaveBeenCalledWith('Alexandra muted for you.');
    isMuted.mockReturnValue(true);
    action.run();
    expect(toggleMute).toHaveBeenCalledTimes(1);
    expect(getUserActions(alex.id, deps)[1].label).toBe('Unmute voice for me');
  });

  it('does not mute another person if the selected connection has left', () => {
    const getPeer = vi.fn().mockReturnValueOnce(alex);
    const toggleMute = vi.fn();
    const announce = vi.fn();
    const action = getUserActions(alex.id, { ...menu, getPeer, isMuted: () => false, toggleMute, announce })[1];
    action.run();
    expect(toggleMute).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith('Alex has left.');
  });

  it('keeps a private message action pinned to the selected connection', () => {
    const getPeer = vi.fn().mockReturnValue(alex);
    const sendPrivateMessage = vi.fn();
    const announce = vi.fn();
    const action = getUserActions(alex.id, {
      ...menu, getPeer, isMuted: () => false, toggleMute: vi.fn(), announce, sendPrivateMessage,
    }).find((entry) => entry.id === 'message')!;
    getPeer.mockReturnValue({ ...alex, nickname: 'Renamed' });
    action.run();
    expect(sendPrivateMessage).toHaveBeenCalledWith({ ...alex, nickname: 'Renamed' });
    getPeer.mockReturnValue(undefined);
    action.run();
    expect(sendPrivateMessage).toHaveBeenCalledOnce();
    expect(getPeer).toHaveBeenLastCalledWith(alex.id);
    expect(announce).toHaveBeenLastCalledWith('Alex has left.');
  });

  it('uses the grid label and help, and keeps teleport bound to the selected connection', () => {
    const getPeer = vi.fn().mockReturnValue(alex);
    const teleport = vi.fn();
    const deps = { ...menu, getPeer, isMuted: () => false, toggleMute: vi.fn(), announce: vi.fn(), teleport };
    const visit = getUserActions(alex.id, deps)[2];
    expect([visit.label, visit.tooltip]).toEqual(['Visit', 'Go to this person.']);
    visit.run();
    expect(teleport).toHaveBeenCalledWith(alex);
    getPeer.mockReturnValue(undefined);
    visit.run();
    expect(teleport).toHaveBeenCalledTimes(1);
  });

  it('honors a permission refresh while a user menu is open', () => {
    const deps = { ...menu, getPeer: () => alex, isMuted: () => false, toggleMute: vi.fn(),
      announce: vi.fn(), sendPrivateMessage: vi.fn() };
    const message = getUserActions(alex.id, deps)[0];
    deps.actions = actions.filter(row => row.id !== 'message');
    message.run();
    expect(deps.sendPrivateMessage).not.toHaveBeenCalled();
    expect(getUserActions(alex.id, deps).map(row => row.id)).toEqual(['mute', 'teleport']);
  });
});
