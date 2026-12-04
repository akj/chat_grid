import type { IncomingMessage, OutgoingMessage } from '../network/protocol';

export type AuthPolicy = {
  usernameMinLength: number;
  usernameMaxLength: number;
  passwordMinLength: number;
  passwordMaxLength: number;
};

type AuthMode = 'login' | 'register';

type AuthDom = {
  loginView: HTMLElement;
  registerView: HTMLElement;
  authUsername: HTMLInputElement;
  authPassword: HTMLInputElement;
  registerUsername: HTMLInputElement;
  registerPassword: HTMLInputElement;
  registerPasswordConfirm: HTMLInputElement;
  registerEmail: HTMLInputElement;
  authPolicyHintRegister: HTMLParagraphElement;
  authSessionView: HTMLElement;
  authSessionText: HTMLParagraphElement;
  authModeSeparator: HTMLElement;
  showRegisterButton: HTMLButtonElement;
  connectButton: HTMLButtonElement;
  logoutButton: HTMLButtonElement;
};

type AuthControllerDeps = {
  dom: AuthDom;
  authPolicyStorageKey: string;
  authSessionCookieSetUrl: string;
  authSessionCookieClearUrl: string;
  authSessionCookieClientHeader: string;
  initialAuthUsername: string;
  isRunning: () => boolean;
  isVoiceConfigured?: () => boolean;
  isMuted: () => boolean;
  isConnecting: () => boolean;
  setConnecting: (value: boolean) => void;
  applyMuteToTrack: (muted: boolean) => void;
  signalingSend: (message: OutgoingMessage) => void;
  disconnect: (terminalReason?: string) => void;
  saveAuthUsername: (username: string) => void;
  setConnectionStatus: (message: string) => void;
  updateStatus: (message: string) => void;
  pushChatMessage: (message: string) => void;
  clearChatHistory?: () => void;
  onServerAdminMenuActions: (actions: Array<{ id: string; label: string; tooltip?: string }> | null | undefined) => void;
};

type AuthUiDeps = {
  connect: () => Promise<void>;
};

type WelcomeAuth = Extract<IncomingMessage, { type: 'welcome' }>['auth'];

/**
 * Creates the auth/session controller used by the pre-connect UI and auth packet flow.
 */
export function createAuthController(deps: AuthControllerDeps): {
  initializeUi: () => void;
  setupUiHandlers: (uiDeps: AuthUiDeps) => void;
  updateConnectAvailability: () => void;
  getVoiceSendAllowed: () => boolean;
  applyVoiceSendPermission: () => void;
  getAuthUserId: () => string;
  beginConnection: (allowCredentials: boolean) => boolean;
  sendAuthRequest: () => void;
  setAuthMode: (mode: AuthMode) => void;
  handleAuthRequired: (message: Extract<IncomingMessage, { type: 'auth_required' }>) => void;
  handleAuthResult: (message: Extract<IncomingMessage, { type: 'auth_result' }>) => Promise<void>;
  handleSessionReplaced: (message: Extract<IncomingMessage, { type: 'session_replaced' }>) => void;
  handleAuthPermissions: (message: Extract<IncomingMessage, { type: 'auth_permissions' }>) => void;
  applyWelcomeAuth: (
    auth: WelcomeAuth,
    adminMenuActions: Array<{ id: string; label: string; tooltip?: string }> | null | undefined,
  ) => void;
  logOutAccount: () => void;
} {
  let authMode: AuthMode = 'login';
  let authUsername = deps.initialAuthUsername;
  // Only the account name survives an explicit logout. The manual credential
  // belongs to this open grid tab and never goes into browser storage.
  const rememberedNameKey = `chatGridLoginName:${deps.authSessionCookieSetUrl}`;
  let reconnectToken = '';
  let submittingReconnect = false;
  let authUserId = '';
  let historyOwnerId = '';
  let authPolicy: AuthPolicy | null = null;
  let voiceSendAllowed = false;
  let pendingAuthRequest = false;
  let sessionReplaced = false;
  let credentialsAllowed = false;

  function sanitizeAuthUsername(value: string): string {
    return value.trim().toLowerCase();
  }

  function withinLength(value: string, minimum: number, maximum: number): boolean {
    const length = Array.from(value).length;
    return length >= minimum && length <= maximum;
  }

  /** Reapply current authorization and user mute state after microphone replacement. */
  function applyVoiceSendPermission(): void {
    if (voiceSendAllowed) {
      deps.applyMuteToTrack(deps.isMuted());
      return;
    }
    deps.applyMuteToTrack(true);
  }

  function applyVoiceGrant(allowed: boolean | undefined): void {
    voiceSendAllowed = allowed === true;
    applyVoiceSendPermission();
  }

  function applyAuthPolicy(policy: unknown): void {
    if (!policy || typeof policy !== 'object') return;
    const raw = policy as Partial<AuthPolicy>;
    const usernameMin = Number(raw.usernameMinLength);
    const usernameMax = Number(raw.usernameMaxLength);
    const passwordMin = Number(raw.passwordMinLength);
    const passwordMax = Number(raw.passwordMaxLength);
    if (
      !Number.isInteger(usernameMin) ||
      !Number.isInteger(usernameMax) ||
      !Number.isInteger(passwordMin) ||
      !Number.isInteger(passwordMax)
    ) {
      return;
    }
    if (usernameMin < 1 || usernameMax < usernameMin || passwordMin < 1 || passwordMax < passwordMin) {
      return;
    }
    authPolicy = {
      usernameMinLength: usernameMin,
      usernameMaxLength: usernameMax,
      passwordMinLength: passwordMin,
      passwordMaxLength: passwordMax,
    };
    localStorage.setItem(deps.authPolicyStorageKey, JSON.stringify(authPolicy));
    deps.dom.authPolicyHintRegister.textContent = `Username, ${usernameMin}-${usernameMax} characters. Password, ${passwordMin}-${passwordMax} characters.`;
    deps.dom.authUsername.minLength = usernameMin;
    deps.dom.authUsername.maxLength = usernameMax;
    deps.dom.registerUsername.minLength = usernameMin;
    deps.dom.registerUsername.maxLength = usernameMax;
    deps.dom.authPassword.minLength = passwordMin;
    // HTML maxlength counts UTF-16 code units, while the server counts Unicode code points.
    deps.dom.authPassword.removeAttribute('maxlength');
    deps.dom.registerPassword.minLength = passwordMin;
    deps.dom.registerPassword.removeAttribute('maxlength');
    deps.dom.registerPasswordConfirm.minLength = passwordMin;
    deps.dom.registerPasswordConfirm.removeAttribute('maxlength');
    updateConnectAvailability();
  }

  function loadPersistedAuthPolicy(): void {
    const raw = localStorage.getItem(deps.authPolicyStorageKey);
    if (!raw) return;
    try {
      applyAuthPolicy(JSON.parse(raw));
    } catch {
      // Ignore malformed persisted policy and keep live server policy source of truth.
    }
  }

  function resetLocalSessionHint(): void {
    authUserId = '';
    authUsername = '';
    deps.dom.authUsername.value = localStorage.getItem(rememberedNameKey) || deps.dom.authUsername.value;
    deps.dom.registerUsername.value = '';
  }

  function updateConnectAvailability(): void {
    const hasSavedSessionHint = sanitizeAuthUsername(authUsername).length > 0;
    const showLogout = deps.isRunning() || (hasSavedSessionHint && !sessionReplaced);
    deps.dom.logoutButton.classList.toggle('hidden', !showLogout);
    deps.dom.logoutButton.disabled = !showLogout;
    if (deps.isRunning()) {
      deps.dom.connectButton.textContent = 'Connect';
      deps.dom.connectButton.disabled = true;
      deps.dom.loginView.classList.add('hidden');
      deps.dom.registerView.classList.add('hidden');
      deps.dom.authSessionView.classList.add('hidden');
      return;
    }
    if (hasSavedSessionHint) {
      deps.dom.authSessionText.textContent = `Connect as ${sanitizeAuthUsername(authUsername)}.`;
      deps.dom.showRegisterButton.classList.add('hidden');
      deps.dom.authModeSeparator.classList.add('hidden');
      deps.dom.loginView.classList.add('hidden');
      deps.dom.registerView.classList.add('hidden');
      deps.dom.authSessionView.classList.remove('hidden');
    } else {
      deps.dom.showRegisterButton.classList.remove('hidden');
      deps.dom.authModeSeparator.classList.remove('hidden');
      deps.dom.showRegisterButton.textContent = authMode === 'login' ? 'Register' : 'Login';
      deps.dom.loginView.classList.toggle('hidden', authMode !== 'login');
      deps.dom.registerView.classList.toggle('hidden', authMode !== 'register');
      deps.dom.authSessionView.classList.add('hidden');
    }
    const usernameMin = authPolicy?.usernameMinLength ?? 1;
    const usernameMax = authPolicy?.usernameMaxLength ?? 128;
    const passwordMin = authPolicy?.passwordMinLength ?? 1;
    const passwordMax = authPolicy?.passwordMaxLength ?? 256;
    const credentialsFit = (username: string, password: string) =>
      withinLength(username.trim(), usernameMin, usernameMax) && withinLength(password, passwordMin, passwordMax);
    const hasLoginCredentials = credentialsFit(deps.dom.authUsername.value, deps.dom.authPassword.value);
    const hasRegisterCredentials =
      credentialsFit(deps.dom.registerUsername.value, deps.dom.registerPassword.value) &&
      deps.dom.registerPassword.value === deps.dom.registerPasswordConfirm.value;
    const authReady = authMode === 'login'
      ? hasSavedSessionHint || hasLoginCredentials || !localStorage.getItem(rememberedNameKey)
      : hasRegisterCredentials;
    deps.dom.connectButton.textContent = hasSavedSessionHint
      ? 'Connect'
      : authMode === 'register'
        ? 'Register & Connect'
        : hasLoginCredentials
          ? 'Log In & Connect'
          : 'Connect';
    deps.dom.connectButton.disabled = deps.isConnecting() || !authReady;
  }

  function setAuthMode(mode: AuthMode): void {
    authMode = mode;
    deps.dom.loginView.classList.toggle('hidden', mode !== 'login');
    deps.dom.registerView.classList.toggle('hidden', mode !== 'register');
    updateConnectAvailability();
  }

  function buildAuthRequestPacket(): OutgoingMessage | null {
    if (authMode === 'login' && authUsername && reconnectToken) {
      return { type: 'auth_reconnect', reconnectToken };
    }
    if (authMode === 'register') {
      const username = deps.dom.registerUsername.value;
      const password = deps.dom.registerPassword.value;
      const email = deps.dom.registerEmail.value.trim();
      if (!username || !password || password !== deps.dom.registerPasswordConfirm.value) return null;
      return { type: 'auth_register', username, password, ...(email ? { email } : {}) };
    }
    const username = deps.dom.authUsername.value;
    const password = deps.dom.authPassword.value;
    if (!username || !password) return null;
    return { type: 'auth_login', username, password };
  }

  function sendAuthRequest(): void {
    if (pendingAuthRequest) return;
    const packet = credentialsAllowed ? buildAuthRequestPacket() : null;
    if (!packet) {
      pendingAuthRequest = false;
      deps.setConnectionStatus('Attempting saved session...');
      deps.setConnecting(false);
      updateConnectAvailability();
      return;
    }
    pendingAuthRequest = true;
    submittingReconnect = packet.type === 'auth_reconnect';
    deps.setConnectionStatus('Authenticating...');
    deps.signalingSend(packet);
  }

  function handleAuthRequired(message: Extract<IncomingMessage, { type: 'auth_required' }>): void {
    const hadPendingRequest = pendingAuthRequest;
    authUserId = '';
    applyAuthPolicy(message.authPolicy);
    applyVoiceGrant(false);
    deps.onServerAdminMenuActions([]);
    deps.setConnectionStatus('Authentication required.');
    deps.updateStatus(message.message);
    if (!hadPendingRequest) {
      if (credentialsAllowed && buildAuthRequestPacket()) {
        sendAuthRequest();
        return;
      }
      if (!reconnectToken && sanitizeAuthUsername(authUsername).length > 0) {
        resetLocalSessionHint();
        setAuthMode('login');
      }
      deps.setConnecting(false);
      updateConnectAvailability();
    }
  }

  async function persistHttpOnlySessionCookie(sessionToken: string): Promise<void> {
    const token = sessionToken.trim();
    if (!token) return;
    try {
      const response = await fetch(deps.authSessionCookieSetUrl, {
        method: 'GET',
        credentials: 'include',
        headers: {
          Authorization: `Bearer ${token}`,
          [deps.authSessionCookieClientHeader]: '1',
        },
        cache: 'no-store',
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
    } catch (error) {
      console.warn('Unable to persist auth cookie.', error);
      deps.pushChatMessage('Session save failed. You may need to log in again after refresh.');
    }
  }

  async function clearHttpOnlySessionCookie(deviceReconnectToken?: string): Promise<void> {
    try {
      const token = deviceReconnectToken?.trim();
      const response = await fetch(deps.authSessionCookieClearUrl, {
        method: 'GET',
        credentials: 'include',
        headers: {
          [deps.authSessionCookieClientHeader]: '1',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        cache: 'no-store',
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
    } catch (error) {
      console.warn('Unable to clear auth cookie.', error);
      deps.pushChatMessage('Session clear failed. Your browser may retain an old login cookie.');
    }
  }

  async function handleAuthResult(message: Extract<IncomingMessage, { type: 'auth_result' }>): Promise<void> {
    pendingAuthRequest = false;
    applyAuthPolicy(message.authPolicy);
    if (!message.ok) {
      authUserId = '';
      deps.dom.authPassword.value = '';
      deps.dom.registerPassword.value = '';
      deps.dom.registerPasswordConfirm.value = '';
      if (submittingReconnect && message.clearResumeHint) reconnectToken = '';
      if (message.clearResumeHint && !reconnectToken) {
        resetLocalSessionHint();
        // Another tab may already own the shared cookie. Failed resume only
        // forgets this tab's hint; it must never erase that tab's newer login.
      }
      applyVoiceGrant(false);
      deps.onServerAdminMenuActions([]);
      deps.disconnect(message.message);
      return;
    }

    submittingReconnect = false;
    if (message.username && message.username !== authUsername) reconnectToken = '';
    if (message.reconnectToken) reconnectToken = message.reconnectToken;
    if (message.sessionToken) {
      void persistHttpOnlySessionCookie(message.sessionToken);
    }
    if (message.username) {
      authUsername = message.username;
      deps.saveAuthUsername(message.username);
      localStorage.setItem(rememberedNameKey, message.username);
      deps.dom.authUsername.value = message.username;
      deps.dom.registerUsername.value = message.username;
    }
    applyVoiceGrant(message.voiceSendAllowed);
    deps.onServerAdminMenuActions(message.adminMenuActions);
    deps.dom.authPassword.value = '';
    deps.dom.registerPassword.value = '';
    deps.dom.registerPasswordConfirm.value = '';
    deps.setConnectionStatus('Authenticated. Joining world...');
  }

  function handleAuthPermissions(message: Extract<IncomingMessage, { type: 'auth_permissions' }>): void {
    const hadVoiceSend = voiceSendAllowed;
    applyVoiceGrant(message.voiceSendAllowed);
    deps.onServerAdminMenuActions(message.adminMenuActions);
    if (hadVoiceSend !== voiceSendAllowed && deps.isRunning() && deps.isVoiceConfigured?.() !== false) {
      deps.signalingSend({ type: 'livekit_token_request' });
    }
    if (hadVoiceSend && !voiceSendAllowed) {
      deps.updateStatus('Voice send permission revoked.');
    }
    if (!hadVoiceSend && voiceSendAllowed) {
      deps.updateStatus('Voice send permission granted.');
    }
  }

  /** End this tab's session without changing a newer login's shared cookie. */
  function handleSessionReplaced(message: Extract<IncomingMessage, { type: 'session_replaced' }>): void {
    if (sessionReplaced) return;
    sessionReplaced = true;
    credentialsAllowed = false;
    pendingAuthRequest = false;
    authUserId = '';
    if (!reconnectToken) resetLocalSessionHint();
    deps.dom.authPassword.value = '';
    deps.dom.registerPassword.value = '';
    deps.dom.registerPasswordConfirm.value = '';
    deps.clearChatHistory?.();
    historyOwnerId = '';
    applyVoiceGrant(false);
    deps.onServerAdminMenuActions([]);
    // The normal disconnect path aborts both connect and reconnect attempts,
    // closes signaling, stops local media and clears the world and remote voice.
    deps.disconnect(message.message);
    setAuthMode('login');
    (reconnectToken ? deps.dom.connectButton : deps.dom.authUsername).focus();
  }

  function applyWelcomeAuth(
    auth: WelcomeAuth,
    adminMenuActions: Array<{ id: string; label: string; tooltip?: string }> | null | undefined,
  ): void {
    authUserId = String(auth?.userId || '').trim();
    if (historyOwnerId !== authUserId) deps.clearChatHistory?.();
    historyOwnerId = authUserId;
    applyAuthPolicy(auth?.policy);
    applyVoiceGrant(auth?.voiceSendAllowed);
    deps.onServerAdminMenuActions(adminMenuActions);
  }

  function logOutAccount(): void {
    // A queued click from the displaced tab must not clear the winner's cookie.
    if (sessionReplaced) return;
    const deviceReconnectToken = reconnectToken;
    reconnectToken = '';
    if (authUsername) localStorage.setItem(rememberedNameKey, authUsername);
    deps.clearChatHistory?.();
    historyOwnerId = '';
    authUserId = '';
    authUsername = '';
    deps.dom.authUsername.value = localStorage.getItem(rememberedNameKey) || '';
    deps.dom.authPassword.value = '';
    void clearHttpOnlySessionCookie(deviceReconnectToken);
    deps.saveAuthUsername('');
    applyVoiceGrant(false);
    deps.onServerAdminMenuActions([]);
    if (deps.isRunning()) {
      deps.signalingSend({ type: 'auth_logout' });
    }
    deps.disconnect();
    setAuthMode('login');
    deps.updateStatus('Logged out.');
    updateConnectAvailability();
  }

  function setupUiHandlers(uiDeps: AuthUiDeps): void {
    deps.dom.showRegisterButton.addEventListener('click', () => {
      if (authMode === 'login') {
        setAuthMode('register');
        deps.dom.registerUsername.focus();
      } else {
        setAuthMode('login');
        deps.dom.authUsername.focus();
      }
    });
    deps.dom.logoutButton.addEventListener('click', () => {
      logOutAccount();
    });
    deps.dom.authUsername.addEventListener('input', () => {
      updateConnectAvailability();
    });
    deps.dom.authPassword.addEventListener('input', () => {
      updateConnectAvailability();
    });
    deps.dom.registerUsername.addEventListener('input', () => {
      updateConnectAvailability();
    });
    deps.dom.registerPassword.addEventListener('input', () => {
      updateConnectAvailability();
    });
    deps.dom.registerPasswordConfirm.addEventListener('input', () => {
      updateConnectAvailability();
    });
    deps.dom.registerEmail.addEventListener('input', () => {
      updateConnectAvailability();
    });

    const submitAuthOnEnter = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter') return;
      if (deps.dom.connectButton.disabled) return;
      event.preventDefault();
      void uiDeps.connect();
    };
    deps.dom.authUsername.addEventListener('keydown', submitAuthOnEnter);
    deps.dom.authPassword.addEventListener('keydown', submitAuthOnEnter);
    deps.dom.registerUsername.addEventListener('keydown', submitAuthOnEnter);
    deps.dom.registerPassword.addEventListener('keydown', submitAuthOnEnter);
    deps.dom.registerPasswordConfirm.addEventListener('keydown', submitAuthOnEnter);
    deps.dom.registerEmail.addEventListener('keydown', submitAuthOnEnter);
  }

  function initializeUi(): void {
    deps.dom.authUsername.value = sanitizeAuthUsername(authUsername || localStorage.getItem(rememberedNameKey) || '');
    deps.dom.registerUsername.value = sanitizeAuthUsername(authUsername);
    loadPersistedAuthPolicy();
    setAuthMode('login');
    updateConnectAvailability();
  }

  return {
    initializeUi,
    setupUiHandlers,
    updateConnectAvailability,
    getVoiceSendAllowed: () => voiceSendAllowed,
    applyVoiceSendPermission,
    getAuthUserId: () => authUserId,
    beginConnection: (allowCredentials) => {
      submittingReconnect = false;
      sessionReplaced = false;
      pendingAuthRequest = false;
      credentialsAllowed = allowCredentials;
      return allowCredentials && buildAuthRequestPacket() !== null;
    },
    sendAuthRequest,
    setAuthMode,
    handleAuthRequired,
    handleAuthResult,
    handleSessionReplaced,
    handleAuthPermissions,
    applyWelcomeAuth,
    logOutAccount,
  };
}
