import { describe, expect, it } from 'vitest';
import { resolveMainModeCommand } from './mainCommandRouter';
import { projectMainModeCommands } from './mainModeCommands';
import projection from './commandMenu.fixture.json';

describe('turning and effects shortcuts', () => {
  it('binds Shift+E to effects independently of the audio mode', () => {
    expect(resolveMainModeCommand('KeyE', true)).toBe('openEffectSelect');
    const commands = projectMainModeCommands(projection);
    expect(commands.find((command) => command.id === 'openEffectSelect')?.shortcut).toBe('Shift+E');
  });

  it('always binds Q/E and exposes both turning commands', () => {
    expect(resolveMainModeCommand('KeyQ', false)).toBe('turnLeft');
    expect(resolveMainModeCommand('KeyE', false)).toBe('turnRight');
    expect(resolveMainModeCommand('KeyQ', true)).toBeNull();
    const commands = projectMainModeCommands(projection);
    expect(commands.find((command) => command.id === 'turnLeft')?.shortcut).toBe('Q');
    expect(commands.find((command) => command.id === 'turnRight')?.shortcut).toBe('E');
  });
});
