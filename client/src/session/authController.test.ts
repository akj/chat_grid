// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import { createAuthController } from './authController';
import { createInitialState } from '../state/gameState';
import { runConnectFlow, runDisconnectFlow, type ConnectFlowDeps } from './connectionFlow';
import { incomingMessageSchema, type IncomingMessage } from '../network/protocol';
import { SettingsStore } from '../settings/settingsStore';

function createAuthDom(): Parameters<typeof createAuthController>[0]['dom'] {
  const elements = Object.fromEntries([
    'loginView', 'registerView', 'authUsername', 'authPassword', 'registerUsername',
    'registerPassword', 'registerPasswordConfirm', 'registerEmail', 'authPolicyHintRegister',
    'authSessionView', 'authSessionText', 'authModeSeparator', 'showRegisterButton',
    'connectButton', 'logoutButton',
  ].map((key) => [key, document.createElement('input')]));
  return elements as unknown as Parameters<typeof createAuthController>[0]['dom'];
}

describe('microphone permission reapplication', () => {
  it.each([
    { voiceSendAllowed: true, muted: false, expectedMuted: false },
    { voiceSendAllowed: true, muted: true, expectedMuted: true },
    { voiceSendAllowed: false, muted: false, expectedMuted: true },
  ])('restores the current voice/mute policy: $expectedMuted', ({ voiceSendAllowed, muted, expectedMuted }) => {
    const applyMuteToTrack = vi.fn();
    const signalingSend = vi.fn();
    const controller = createAuthController({
      // These authorization operations do not access the pre-connect form.
      dom: {} as Parameters<typeof createAuthController>[0]['dom'],
      authPolicyStorageKey: 'test',
      authSessionCookieSetUrl: '/session',
      authSessionCookieClearUrl: '/session',
      authSessionCookieClientHeader: 'test',
      initialAuthUsername: '',
      isRunning: () => true,
      isMuted: () => muted,
      isConnecting: () => false,
      setConnecting: vi.fn(),
      applyMuteToTrack,
      signalingSend,
      disconnect: vi.fn(),
      saveAuthUsername: vi.fn(),
      setConnectionStatus: vi.fn(),
      updateStatus: vi.fn(),
      pushChatMessage: vi.fn(),
      onServerAdminMenuActions: vi.fn(),
    });
    controller.handleAuthPermissions({ type: 'auth_permissions', role: 'user', voiceSendAllowed });
    expect(signalingSend.mock.calls).toEqual(voiceSendAllowed ? [[{ type: 'livekit_token_request' }]] : []);
    signalingSend.mockClear();
    controller.handleAuthPermissions({ type: 'auth_permissions', role: 'user', voiceSendAllowed });
    expect(signalingSend).not.toHaveBeenCalled();
    applyMuteToTrack.mockClear();

    // Microphone replacement needs the existing policy applied to the new track.
    controller.applyVoiceSendPermission();

    expect(applyMuteToTrack).toHaveBeenCalledOnce();
    expect(applyMuteToTrack).toHaveBeenCalledWith(expectedMuted);
  });

  it('does not request replacement credentials when the grid has no voice service', () => {
    const signalingSend = vi.fn();
    const controller = createAuthController({
      dom: {} as Parameters<typeof createAuthController>[0]['dom'],
      authPolicyStorageKey: 'test',
      authSessionCookieSetUrl: '/session',
      authSessionCookieClearUrl: '/session',
      authSessionCookieClientHeader: 'test',
      initialAuthUsername: '',
      isRunning: () => true,
      isVoiceConfigured: () => false,
      isMuted: () => false,
      isConnecting: () => false,
      setConnecting: vi.fn(),
      applyMuteToTrack: vi.fn(),
      signalingSend,
      disconnect: vi.fn(),
      saveAuthUsername: vi.fn(),
      setConnectionStatus: vi.fn(),
      updateStatus: vi.fn(),
      pushChatMessage: vi.fn(),
      onServerAdminMenuActions: vi.fn(),
    });
    controller.handleAuthPermissions({ type: 'auth_permissions', role: 'user', voiceSendAllowed: false });
    expect(signalingSend).not.toHaveBeenCalled();
  });
});

it('preserves entered usernames and counts password whitespace and Unicode code points', () => {
  const dom = createAuthDom();
  const signalingSend = vi.fn();
  const auth = createAuthController({
    dom, authPolicyStorageKey: 'auth-policy-test', authSessionCookieSetUrl: '/session',
    authSessionCookieClearUrl: '/session', authSessionCookieClientHeader: 'test',
    initialAuthUsername: '', isRunning: () => false, isMuted: () => false,
    isConnecting: () => false, setConnecting: vi.fn(), applyMuteToTrack: vi.fn(),
    signalingSend, disconnect: vi.fn(), saveAuthUsername: vi.fn(),
    setConnectionStatus: vi.fn(), updateStatus: vi.fn(), pushChatMessage: vi.fn(),
    onServerAdminMenuActions: vi.fn(),
  });
  auth.initializeUi();
  auth.applyWelcomeAuth({
    authenticated: true, userId: '', role: 'user', voiceSendAllowed: false, policy: {
      usernameMinLength: 1, usernameMaxLength: 32, passwordMinLength: 2, passwordMaxLength: 2,
    },
  }, []);
  auth.setAuthMode('register');
  dom.registerUsername.value = 'MixedCase';
  dom.registerPassword.value = ' 😀';
  dom.registerPasswordConfirm.value = ' 😀';
  auth.updateConnectAvailability();
  expect(dom.connectButton.disabled).toBe(false);
  expect(dom.registerPassword.hasAttribute('maxlength')).toBe(false);
  expect(auth.beginConnection(true)).toBe(true);
  auth.sendAuthRequest();
  expect(signalingSend).toHaveBeenCalledWith({ type: 'auth_register', username: 'MixedCase', password: ' 😀' });
});

it.each([false, true])('ends a replaced session once without clearing another tab cookie, connecting=%s', async (connecting) => {
  const dom = createAuthDom();
  document.body.replaceChildren(...Object.values(dom));
  const state = createInitialState();
  state.running = !connecting;
  state.peers.set('old-peer', { id: 'old-peer', nickname: 'Peer', x: 0, y: 0, z: 0, facingDeg: 0, acousticZoneId: 'floor:0' });
  const retry = new AbortController();
  const stopMedia = vi.fn();
  const cleanupVoice = vi.fn();
  const signalingDisconnect = vi.fn();
  const connectionStatus = vi.fn();
  const settings = new SettingsStore();
  settings.saveAuthUsername('winning-user');
  const saveAuthUsername = vi.fn((username: string) => settings.saveAuthUsername(username));
  const fetch = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('fetch', fetch);
  try {
    const disconnect = vi.fn(() => {
      retry.abort();
      runDisconnectFlow({
        state,
        dom: { ...dom, disconnectButton: document.createElement('button'), focusGridButton: document.createElement('button'), canvas: document.createElement('canvas'), instructions: document.createElement('div') },
        signalingDisconnect,
        mediaStopLocalMedia: stopMedia,
        peerManagerCleanupAll: cleanupVoice,
        radioCleanupAll: vi.fn(), emitCleanupAll: vi.fn(),
        mediaSetConnecting: vi.fn(), updateConnectAvailability: vi.fn(),
        updateStatus: vi.fn(), playLogoutSound: vi.fn(),
      } as unknown as ConnectFlowDeps);
    });
    const signalingSend = vi.fn();
    const auth = createAuthController({
      dom, authPolicyStorageKey: 'test', authSessionCookieSetUrl: '/session/set',
      authSessionCookieClearUrl: '/session/clear', authSessionCookieClientHeader: 'test',
      initialAuthUsername: 'user', isRunning: () => state.running, isMuted: () => false,
      isConnecting: () => connecting && !retry.signal.aborted, setConnecting: vi.fn(),
      applyMuteToTrack: vi.fn(), signalingSend, disconnect, saveAuthUsername,
      setConnectionStatus: connectionStatus, updateStatus: vi.fn(), pushChatMessage: vi.fn(),
      clearChatHistory: vi.fn(), onServerAdminMenuActions: vi.fn(),
    });
    auth.initializeUi();
    auth.applyWelcomeAuth({ authenticated: true, userId: 'account', voiceSendAllowed: true }, []);
    dom.authPassword.value = 'old password';
    const message = incomingMessageSchema.parse({ type: 'session_replaced', message: 'You were signed out because this account logged in elsewhere.' });
    if (message.type !== 'session_replaced') throw new Error('Wrong packet');
    auth.handleSessionReplaced(message);
    auth.handleSessionReplaced(message);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(retry.signal.aborted).toBe(true);
    expect(stopMedia).toHaveBeenCalledOnce();
    expect(cleanupVoice).toHaveBeenCalledOnce();
    expect(signalingDisconnect).toHaveBeenCalledOnce();
    expect(state.running).toBe(false);
    expect(state.peers.size).toBe(0);
    expect(auth.getAuthUserId()).toBe('');
    expect(auth.getVoiceSendAllowed()).toBe(false);
    expect(dom.authPassword.value).toBe('');
    expect(dom.loginView.classList.contains('hidden')).toBe(false);
    expect(document.activeElement).toBe(dom.authUsername);
    expect(saveAuthUsername).not.toHaveBeenCalled();
    expect(settings.loadAuthUsername()).toBe('winning-user');
    expect(disconnect).toHaveBeenCalledWith(message.message);
    expect(fetch).not.toHaveBeenCalled();
    auth.logOutAccount();
    expect(fetch).not.toHaveBeenCalled();
    expect(settings.loadAuthUsername()).toBe('winning-user');
    // A server auth prompt must not retransmit credentials left by the old session.
    auth.handleAuthRequired({ type: 'auth_required', message: 'Authentication required.' });
    expect(signalingSend).not.toHaveBeenCalled();
    await auth.handleAuthResult({ type: 'auth_result', ok: false, message: 'Session expired.', clearResumeHint: true });
    expect(fetch).not.toHaveBeenCalled();
    expect(settings.loadAuthUsername()).toBe('winning-user');
    dom.authUsername.value = 'user';
    dom.authPassword.value = 'new password';
    expect(auth.beginConnection(false)).toBe(false);
    auth.sendAuthRequest();
    expect(signalingSend).not.toHaveBeenCalled();
    expect(auth.beginConnection(true)).toBe(true);
    auth.sendAuthRequest();
    expect(signalingSend).toHaveBeenCalledExactlyOnceWith({ type: 'auth_login', username: 'user', password: 'new password' });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('uses the rotated device credential only for deliberate Connect and remembers the name after logout', async () => {
  const dom = createAuthDom();
  const signalingSend = vi.fn();
  const auth = createAuthController({
    dom, authPolicyStorageKey: 'switch-policy', authSessionCookieSetUrl: '/switch/session/set',
    authSessionCookieClearUrl: '/switch/session/clear', authSessionCookieClientHeader: 'test',
    initialAuthUsername: '', isRunning: () => false, isMuted: () => true,
    isConnecting: () => false, setConnecting: vi.fn(), applyMuteToTrack: vi.fn(),
    signalingSend, disconnect: vi.fn(), saveAuthUsername: vi.fn(),
    setConnectionStatus: vi.fn(), updateStatus: vi.fn(), pushChatMessage: vi.fn(),
    onServerAdminMenuActions: vi.fn(),
  });
  const fetch = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', fetch);
  try {
    auth.initializeUi();
    await auth.handleAuthResult({ type: 'auth_result', ok: true, message: 'Welcome', username: 'alice', reconnectToken: 'first' });
    auth.handleSessionReplaced({ type: 'session_replaced', message: 'Signed in elsewhere.' });
    expect(dom.connectButton.textContent).toBe('Connect');
    expect(auth.beginConnection(false)).toBe(false);
    auth.handleAuthRequired({ type: 'auth_required', message: 'Please log in.' });
    expect(signalingSend).not.toHaveBeenCalled();
    for (const token of ['first', 'rotated']) {
      expect(auth.beginConnection(true)).toBe(true);
      auth.sendAuthRequest();
      expect(signalingSend).toHaveBeenLastCalledWith({ type: 'auth_reconnect', reconnectToken: token });
      await auth.handleAuthResult({ type: 'auth_result', ok: true, message: 'Welcome', username: 'alice', reconnectToken: 'rotated' });
    }
    auth.logOutAccount();
    const clearCall = fetch.mock.calls.find(([url]) => url === '/switch/session/clear');
    expect(clearCall?.[1]).toMatchObject({ headers: expect.objectContaining({ Authorization: 'Bearer rotated' }) });
    expect(dom.authUsername.value).toBe('alice');
    expect(dom.loginView.classList.contains('hidden')).toBe(false);
    expect(dom.connectButton.disabled).toBe(true);
    expect(auth.beginConnection(true)).toBe(false);
    dom.authPassword.value = 'new password';
    expect(auth.beginConnection(true)).toBe(true);
    auth.sendAuthRequest();
    expect(signalingSend).toHaveBeenLastCalledWith({ type: 'auth_login', username: 'alice', password: 'new password' });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('reveals deliberate login after denied passive resume without changing the winning saved hint', () => {
  const dom = createAuthDom();
  const settings = new SettingsStore();
  settings.saveAuthUsername('winning-user');
  const signalingSend = vi.fn();
  const auth = createAuthController({
    dom, authPolicyStorageKey: 'test', authSessionCookieSetUrl: '/session/set',
    authSessionCookieClearUrl: '/session/clear', authSessionCookieClientHeader: 'test',
    initialAuthUsername: settings.loadAuthUsername(), isRunning: () => false,
    isMuted: () => false, isConnecting: () => false, setConnecting: vi.fn(),
    applyMuteToTrack: vi.fn(), signalingSend, disconnect: vi.fn(),
    saveAuthUsername: (username) => settings.saveAuthUsername(username),
    setConnectionStatus: vi.fn(), updateStatus: vi.fn(), pushChatMessage: vi.fn(),
    onServerAdminMenuActions: vi.fn(),
  });
  auth.initializeUi();
  expect(dom.loginView.classList.contains('hidden')).toBe(true);
  expect(auth.beginConnection(false)).toBe(false);
  auth.sendAuthRequest();
  auth.handleAuthRequired({ type: 'auth_required', message: 'Account already connected. Log in to replace that session.' });
  expect(dom.loginView.classList.contains('hidden')).toBe(false);
  expect(dom.authSessionView.classList.contains('hidden')).toBe(true);
  expect(settings.loadAuthUsername()).toBe('winning-user');
  expect(signalingSend).not.toHaveBeenCalled();
  dom.authUsername.value = 'winning-user';
  dom.authPassword.value = 'password';
  expect(auth.beginConnection(true)).toBe(true);
  auth.sendAuthRequest();
  expect(signalingSend).toHaveBeenCalledExactlyOnceWith({ type: 'auth_login', username: 'winning-user', password: 'password' });
});

it.each([false, true])('tears down a pending auth connection and announces its terminal reason once, clear hint=%s', async (clearResumeHint) => {
  const dom = createAuthDom();
  const state = createInitialState();
  const statusUpdates: string[] = [];
  const abort = new AbortController();
  let onMessage: ((message: unknown) => Promise<void>) | undefined;
  let onDisconnected: (() => void) | undefined;
  let finishTransport!: () => void;
  let auth: ReturnType<typeof createAuthController>;
  const signalingDisconnect = vi.fn(() => onDisconnected?.());
  const flowDeps: ConnectFlowDeps = {
    state,
    dom: { ...dom, disconnectButton: document.createElement('button'), focusGridButton: document.createElement('button'), canvas: document.createElement('canvas'), instructions: document.createElement('div'), audioInputSelect: document.createElement('select') },
    updateStatus: (message) => { statusUpdates.push(message); },
    updateConnectAvailability: () => auth.updateConnectAvailability(), mediaIsConnecting: () => false,
    mediaSetConnecting: vi.fn(), mediaStopLocalMedia: vi.fn(),
    signalingConnect: (handler, disconnected) => {
      onMessage = handler;
      onDisconnected = disconnected;
      return new Promise<void>((resolve) => { finishTransport = resolve; });
    },
    signalingSendAuth: vi.fn(), signalingDisconnect,
    onMessage: async (message) => auth.handleAuthResult(message as Extract<IncomingMessage, { type: 'auth_result' }>),
    peerManagerCleanupAll: vi.fn(), radioCleanupAll: vi.fn(), emitCleanupAll: vi.fn(), playLogoutSound: vi.fn(),
  };
  const settings = new SettingsStore();
  settings.saveAuthUsername('remembered-user');
  auth = createAuthController({
    dom, authPolicyStorageKey: 'test', authSessionCookieSetUrl: '/session/set',
    authSessionCookieClearUrl: '/session/clear', authSessionCookieClientHeader: 'test',
    initialAuthUsername: settings.loadAuthUsername(), isRunning: () => state.running,
    isMuted: () => false, isConnecting: () => false, setConnecting: vi.fn(),
    applyMuteToTrack: vi.fn(), signalingSend: vi.fn(), disconnect: (reason) => {
      abort.abort();
      runDisconnectFlow(flowDeps, reason);
    },
    saveAuthUsername: (username) => settings.saveAuthUsername(username),
    setConnectionStatus: vi.fn(), updateStatus: vi.fn(),
    pushChatMessage: vi.fn(), onServerAdminMenuActions: vi.fn(),
  });
  const connectPromise = runConnectFlow(flowDeps, abort.signal);
  finishTransport();
  await Promise.resolve();
  await Promise.resolve();
  expect(onMessage).toBeDefined();
  auth.initializeUi();
  const message = { type: 'auth_result' as const, ok: false, message: 'Session service temporarily unavailable.', clearResumeHint };
  await onMessage!(message);
  await connectPromise;
  onDisconnected!();
  await onMessage!({ ...message, message: 'A response from the closed connection.' });
  expect(settings.loadAuthUsername()).toBe('remembered-user');
  expect(dom.authSessionView.classList.contains('hidden')).toBe(clearResumeHint);
  expect(statusUpdates).toEqual([message.message]);
  expect(signalingDisconnect).toHaveBeenCalled();
});

it.each([false, true])('logs out and cancels recovery while disconnected, connecting=%s', (connecting) => {
  const controller = new AbortController();
  const disconnect = vi.fn(() => controller.abort());
  const signalingSend = vi.fn();
  const clearChatHistory = vi.fn();
  const dom = createAuthDom();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
  try {
    const auth = createAuthController({
      dom,
      authPolicyStorageKey: 'test',
      authSessionCookieSetUrl: '/session',
      authSessionCookieClearUrl: '/session',
      authSessionCookieClientHeader: 'test',
      initialAuthUsername: 'user',
      isRunning: () => false,
      isMuted: () => false,
      isConnecting: () => connecting,
      setConnecting: vi.fn(),
      applyMuteToTrack: vi.fn(),
      signalingSend,
      disconnect,
      saveAuthUsername: vi.fn(),
      setConnectionStatus: vi.fn(),
      updateStatus: vi.fn(),
      pushChatMessage: vi.fn(),
      clearChatHistory,
      onServerAdminMenuActions: vi.fn(),
    });
    auth.applyWelcomeAuth({ authenticated: true, userId: 'first' }, []);
    expect(clearChatHistory).toHaveBeenCalledOnce();
    auth.applyWelcomeAuth({ authenticated: true, userId: 'first' }, []);
    expect(clearChatHistory).toHaveBeenCalledOnce();
    auth.applyWelcomeAuth({ authenticated: true, userId: 'second' }, []);
    expect(clearChatHistory).toHaveBeenCalledTimes(2);
    auth.logOutAccount();
    expect(clearChatHistory).toHaveBeenCalledTimes(3);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(controller.signal.aborted).toBe(true);
    expect(signalingSend).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
