import { describe, expect, it } from 'vitest';
import { authRequiredSchema, welcomeMessageSchema } from '../network/protocol';
import { versionRefreshTarget } from './releaseVersion';

describe('shared release refresh', () => {
  it('uses the release advertised before login and on welcome', () => {
    const auth = authRequiredSchema.parse({ type: 'auth_required', message: '', serverVersion: '0.2.0' });
    const welcome = welcomeMessageSchema.shape.serverInfo.unwrap().parse({ instanceId: 'grid', serverVersion: '0.2.0' });
    expect(versionRefreshTarget('0.1.1', auth.serverVersion, '')).toBe('0.2.0');
    expect(versionRefreshTarget('0.1.1', welcome.serverVersion, '')).toBe('0.2.0');
    expect(versionRefreshTarget('0.2.0', welcome.serverVersion, '')).toBeNull();
  });

  it('bounds refresh attempts to one per target across navigation', () => {
    expect(versionRefreshTarget('0.1.1', '0.2.0', '?v=0.2.0&t=123')).toBeNull();
    expect(versionRefreshTarget('0.2.0', '0.1.1 S508', '?v=0.1.1+S508&t=123')).toBeNull();
    expect(versionRefreshTarget('0.1.1', '0.2.1', '?v=0.2.0&t=123')).toBe('0.2.1');
    expect(versionRefreshTarget('0.1.1', undefined, '')).toBeNull();
  });
});
