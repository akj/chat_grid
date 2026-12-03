import { describe, expect, it, vi } from 'vitest';
import { createMicrophoneCapture } from './microphoneCapture';

function setup(configured: boolean, allowed: boolean) {
  let running = true;
  let hasCapture = false;
  let voiceConfigured = configured;
  let voiceSendAllowed = allowed;
  const checkPermission = vi.fn(async () => true);
  const startCapture = vi.fn(async () => { hasCapture = true; });
  const stopCapture = vi.fn(() => { hasCapture = false; });
  const onPermissionRequired = vi.fn();
  const onFailure = vi.fn();
  const capture = createMicrophoneCapture({
    isRunning: () => running,
    isVoiceConfigured: () => voiceConfigured,
    isVoiceSendAllowed: () => voiceSendAllowed,
    hasCapture: () => hasCapture,
    preferredInputDeviceId: () => 'preferred-mic',
    checkPermission,
    startCapture,
    stopCapture,
    onPermissionRequired,
    onFailure,
  });
  return {
    capture,
    checkPermission,
    startCapture,
    stopCapture,
    onPermissionRequired,
    onFailure,
    setRunning: (value: boolean) => { running = value; },
    setVoiceConfigured: (value: boolean) => { voiceConfigured = value; },
    setVoiceSendAllowed: (value: boolean) => { voiceSendAllowed = value; },
    hasCapture: () => hasCapture,
  };
}

describe('microphone capture coordinator', () => {
  it('does not request microphone access on voice-disabled or receive-only welcome', async () => {
    const disabled = setup(false, true);
    const receiveOnly = setup(true, false);
    await disabled.capture.onWelcome();
    await receiveOnly.capture.onWelcome();
    expect(disabled.checkPermission).not.toHaveBeenCalled();
    expect(disabled.startCapture).not.toHaveBeenCalled();
    expect(receiveOnly.checkPermission).not.toHaveBeenCalled();
    expect(receiveOnly.startCapture).not.toHaveBeenCalled();
    expect(disabled.onPermissionRequired).not.toHaveBeenCalled();
    expect(receiveOnly.onPermissionRequired).not.toHaveBeenCalled();
  });

  it('starts on a configured send grant and stops on revocation', async () => {
    const test = setup(true, false);
    await test.capture.onWelcome();
    test.setVoiceSendAllowed(true);
    test.capture.onVoicePermissionChange(false, true);
    await vi.waitFor(() => expect(test.startCapture).toHaveBeenCalledOnce());
    expect(test.startCapture).toHaveBeenCalledWith('preferred-mic');
    expect(test.hasCapture()).toBe(true);

    test.setVoiceSendAllowed(false);
    test.capture.onVoicePermissionChange(true, false);
    expect(test.hasCapture()).toBe(false);
    expect(test.stopCapture).toHaveBeenCalledOnce();
  });

  it('releases an offline device preview when joining a listen-only session', async () => {
    const test = setup(true, false);
    test.setRunning(false);
    await test.capture.ensureForLocalUse();
    expect(test.hasCapture()).toBe(true);
    test.setRunning(true);
    await test.capture.onWelcome();
    expect(test.hasCapture()).toBe(false);
    expect(test.startCapture).toHaveBeenCalledOnce();
  });

  it('discards a queued input selection when audio setup closes during the permission prompt', async () => {
    const test = setup(false, true);
    let finishPermission!: (permitted: boolean) => void;
    test.checkPermission.mockImplementationOnce(() => new Promise(resolve => { finishPermission = resolve; }));
    const preview = test.capture.ensureForLocalUse();
    const selection = test.capture.selectInputDevice('another-mic');
    test.capture.stop();
    finishPermission(true);
    expect(await Promise.all([preview, selection])).toEqual([false, false]);
    expect(test.startCapture).not.toHaveBeenCalled();
  });

  it('allows explicit local microphone use without LiveKit configuration', async () => {
    const test = setup(false, true);
    await test.capture.onWelcome();
    expect(test.startCapture).not.toHaveBeenCalled();
    await expect(test.capture.ensureForLocalUse()).resolves.toBe(true);
    expect(test.startCapture).toHaveBeenCalledOnce();
    expect(test.onPermissionRequired).not.toHaveBeenCalled();
  });

  it('keeps offline audio setup and connected input selection explicit', async () => {
    const offline = setup(false, false);
    offline.setRunning(false);
    await expect(offline.capture.selectInputDevice('offline-mic')).resolves.toBe(true);
    expect(offline.startCapture).toHaveBeenCalledWith('offline-mic');

    const connected = setup(false, true);
    await connected.capture.ensureForLocalUse();
    await expect(connected.capture.selectInputDevice('monitor-mic')).resolves.toBe(true);
    expect(connected.startCapture).toHaveBeenLastCalledWith('monitor-mic');
  });

  it('deduplicates overlapping capture requests and abandons a late grant after revocation', async () => {
    const test = setup(true, true);
    let finishCapture!: () => void;
    test.startCapture.mockImplementationOnce(() => new Promise<void>((resolve) => {
      finishCapture = () => { test.setVoiceSendAllowed(false); resolve(); };
    }));
    const welcome = test.capture.onWelcome();
    const explicit = test.capture.ensureForLocalUse();
    expect(test.checkPermission).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(test.startCapture).toHaveBeenCalledOnce());

    test.setVoiceSendAllowed(false);
    test.capture.onVoicePermissionChange(true, false);
    finishCapture();
    await expect(welcome).resolves.toBe(false);
    await expect(explicit).resolves.toBe(false);
    expect(test.hasCapture()).toBe(false);
    expect(test.stopCapture).toHaveBeenCalled();
  });

  it('reports an explicit microphone permission denial only when capture is requested', async () => {
    const test = setup(false, true);
    test.checkPermission.mockResolvedValue(false);
    await test.capture.onWelcome();
    expect(test.onPermissionRequired).not.toHaveBeenCalled();
    await expect(test.capture.ensureForLocalUse()).resolves.toBe(false);
    expect(test.onPermissionRequired).toHaveBeenCalledOnce();
    expect(test.startCapture).not.toHaveBeenCalled();
  });
});
