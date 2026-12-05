import { describe, expect, it, vi } from 'vitest';
import { welcomeMessageSchema } from '../network/protocol';
import { acceptWelcome } from './welcomeHandshake';

const envelope = {
  type: 'welcome', id: 'joining', users: [],
  player: { id: 'joining', nickname: 'Joining', x: 0, y: 0, z: 0, facingDeg: 0, acousticZoneId: 'floor:0' },
  serverInfo: { instanceId: 'grid', serverVersion: '0.2.5' },
};

describe('welcome admission', () => {
  it('acknowledges lightweight preflight and accepts only the final snapshot', () => {
    const acknowledge = vi.fn();
    const refresh = vi.fn(() => false);
    const beginWorld = vi.fn();
    for (const packet of [
      { ...envelope, preflight: true },
      { ...envelope, preflight: false, serverInfo: { ...envelope.serverInfo, motd: 'The current message' } },
    ]) {
      const message = welcomeMessageSchema.parse(packet);
      if (acceptWelcome(message, refresh, acknowledge)) beginWorld(message);
    }
    expect(acknowledge).toHaveBeenCalledOnce();
    expect(beginWorld).toHaveBeenCalledOnce();
    expect(beginWorld).toHaveBeenCalledWith(expect.objectContaining({ preflight: false, serverInfo: expect.objectContaining({ motd: 'The current message' }) }));
  });

  it('refreshes a mismatched client before acknowledging or applying the world', () => {
    const acknowledge = vi.fn();
    const refresh = vi.fn(() => true);
    expect(acceptWelcome(welcomeMessageSchema.parse({ ...envelope, preflight: true }), refresh, acknowledge)).toBe(false);
    expect(refresh).toHaveBeenCalledWith('0.2.5');
    expect(acknowledge).not.toHaveBeenCalled();
  });
});
