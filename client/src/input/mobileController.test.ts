// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupMobileControls, type MobileTextEntry } from './mobileController';
import { setupKeyboardInputHandlers } from './keyboardController';
import { getUserActions } from './userActions';
import type { GameMode } from '../state/gameState';

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing test element: ${id}`);
  return found as T;
}

function setupHarness(privateMessageAction = false, requestCommands?: (apply: (commands: import('./mobileController').MobileCommand[]) => void) => void) {
  document.body.innerHTML = `
    <canvas id="canvas" tabindex="0"></canvas>
    <button id="settingsButton" type="button">Settings</button>
    <div id="settingsModal" class="hidden"></div>
    <input id="enabled" type="checkbox">
    <section id="container" class="hidden">
      <button id="toggle" type="button"></button>
      <div id="body">
        <form id="textForm" class="hidden">
          <label id="textLabel" for="textInput"></label>
          <input id="textInput" type="text">
          <button id="textSubmit" type="submit"></button>
          <button id="textCancel" type="button"></button>
        </form>
        <button id="up" type="button"></button>
        <button id="down" type="button"></button>
        <button id="left" type="button"></button>
        <button id="right" type="button"></button>
        <button id="use" type="button"></button>
        <button id="back" type="button"></button>
        <button id="chat" type="button"></button>
        <button id="commands" type="button"></button>
        <button id="mute" type="button"></button>
        <button id="selectedUserRow" type="button" hidden></button>
        <dialog id="commandDialog">
          <button id="commandClose" type="button"></button>
          <h2 id="commandTitle"></h2>
          <div id="commandList"></div>
        </dialog>
      </div>
    </section>
  `;

  let mode: GameMode = 'normal';
  let muted = false;
  let textValue = '';
  let customTextEntry: MobileTextEntry | null = null;
  let selectedUserLabel: string | null = null;
  const peer = { id: 'alex', nickname: 'Alex', x: 0, y: 0, z: 0, facingDeg: 0, acousticZoneId: 'floor:0' };
  const dispatched: string[] = [];
  const savedEnabled: boolean[] = [];
  const savedExpanded: boolean[] = [];
  const commandDialog = element<HTMLDialogElement>('commandDialog');
  commandDialog.showModal = () => commandDialog.setAttribute('open', '');
  commandDialog.close = () => commandDialog.removeAttribute('open');

  const controller = setupMobileControls({
    dom: {
      container: element('container'),
      body: element('body'),
      toggle: element('toggle'),
      enabled: element('enabled'),
      up: element('up'),
      down: element('down'),
      left: element('left'),
      right: element('right'),
      use: element('use'),
      back: element('back'),
      chat: element('chat'),
      commands: element('commands'),
      mute: element('mute'),
      selectedUserRow: element<HTMLButtonElement>('selectedUserRow'),
      commandDialog,
      commandTitle: element('commandTitle'),
      commandList: element('commandList'),
      commandClose: element('commandClose'),
      textForm: element('textForm'),
      textLabel: element('textLabel'),
      textInput: element('textInput'),
      textSubmit: element('textSubmit'),
      textCancel: element('textCancel'),
    },
    getRunning: () => true,
    getMode: () => mode,
    getMuted: () => muted,
    getCommands: () =>
      mode === 'normal'
        ? [
            {
              id: 'test-command',
              label: 'Test command',
              section: 'Testing',
              tooltip: 'Run the test command.',
              run: () => { dispatched.push('run:test-command'); },
            },
          ]
        : mode === 'listUsers'
          ? privateMessageAction ? getUserActions(peer.id, {
              actions: [{ id: 'message', label: 'Send private message' }],
              teleport: vi.fn(),
              getPeer: () => peer,
              isMuted: () => false,
              toggleMute: vi.fn(),
              announce: vi.fn(),
              sendPrivateMessage: () => { mode = 'chat'; },
            }) : [{
              id: 'mute-user',
              label: 'Mute voice for me',
              section: 'User actions',
              tooltip: 'Mute this user for you.',
              run: () => { dispatched.push('run:mute-user'); },
            }]
          : [],
    requestCommands,
    canRequestCommands: (currentMode) => currentMode === 'normal' || currentMode === 'listItems',
    getSelectedUserLabel: () => selectedUserLabel,
    dispatchInput: (input) => {
      dispatched.push(input.code);
      if (mode === 'chat' && (input.code === 'Enter' || input.code === 'Escape')) mode = 'normal';
    },
    pressDirection: (code) => dispatched.push(`press:${code}`),
    releaseDirection: (code) => dispatched.push(`release:${code}`),
    openChat: () => {
      mode = 'chat';
    },
    focusGrid: () => element('canvas').focus(),
    toggleMute: () => {
      muted = !muted;
    },
    getTextEntry: (): MobileTextEntry | null =>
      mode === 'doorSettingsEdit' ? customTextEntry : mode === 'chat'
        ? { label: 'Chat message', value: textValue, maxLength: 500, inputMode: 'text', submitLabel: 'Send' }
        : null,
    setTextEntry: (value) => {
      textValue = value;
    },
    loadEnabled: () => true,
    saveEnabled: (value) => savedEnabled.push(value),
    loadExpanded: () => true,
    saveExpanded: (value) => savedExpanded.push(value),
  });

  return {
    controller,
    dispatched,
    savedEnabled,
    savedExpanded,
    getMode: () => mode,
    setMode: (value: GameMode) => {
      mode = value;
    },
    getTextValue: () => textValue,
    setCustomTextEntry: (value: MobileTextEntry) => { customTextEntry = value; },
    setSelectedUser: (label: string | null) => { selectedUserLabel = label; },
  };
}

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches: true }) as MediaQueryList),
  });
});

describe('mobile controls', () => {
  it('accepts 500 supplementary characters through the real chat input', () => {
    const harness = setupHarness();
    element<HTMLButtonElement>('chat').click();
    const input = element<HTMLInputElement>('textInput');
    expect(input.maxLength).toBe(1000);
    input.value = '😀'.repeat(501);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(harness.getTextValue()).toBe('😀'.repeat(500));
    expect(input.value).toBe(harness.getTextValue());
  });

  it('opens native chat entry and submits through the shared mode dispatcher', () => {
    const harness = setupHarness();

    element<HTMLButtonElement>('chat').click();
    expect(harness.getMode()).toBe('chat');
    expect(element('textForm').classList.contains('hidden')).toBe(false);
    expect(element<HTMLLabelElement>('textLabel').textContent).toBe('Chat message');
    expect(element<HTMLButtonElement>('textSubmit').textContent).toBe('Send');

    const input = element<HTMLInputElement>('textInput');
    input.value = 'hello mobile';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(harness.getTextValue()).toBe('hello mobile');

    element<HTMLFormElement>('textForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(harness.dispatched).toContain('Enter');
    expect(harness.getMode()).toBe('normal');
    expect(element('textForm').classList.contains('hidden')).toBe(true);
  });

  it('masks PIN entry, resets the confirmation field in the same mode and clears it on exit', () => {
    const harness = setupHarness();
    harness.setMode('doorSettingsEdit');
    const config: MobileTextEntry = { label: 'New PIN', value: '0042', maxLength: 12, inputMode: 'numeric', secret: true, submitLabel: 'Save' };
    harness.setCustomTextEntry(config);
    harness.controller.sync();
    const input = element<HTMLInputElement>('textInput');
    expect(input.type).toBe('password');
    expect(input.inputMode).toBe('numeric');
    expect(input.autocomplete).toBe('off');
    expect(input.value).toBe('0042');
    input.value = '0012345678901';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(harness.getTextValue()).toBe('001234567890');
    input.focus();
    harness.setCustomTextEntry({ ...config, label: 'Confirm new PIN', value: '' });
    harness.controller.sync();
    expect(input.value).toBe('');
    input.value = '0042';
    harness.setMode('doorSettings');
    harness.controller.sync();
    expect(input.value).toBe('');
    expect(element('textForm').classList.contains('hidden')).toBe(true);
  });

  it('routes directional menu input and keeps command states contextual', () => {
    const harness = setupHarness();
    harness.setMode('commandPalette');
    harness.controller.sync();

    element<HTMLButtonElement>('up').click();
    expect(harness.dispatched).toContain('ArrowUp');
    expect(element<HTMLButtonElement>('up').getAttribute('aria-label')).toBe('Up');
    expect(element<HTMLButtonElement>('use').textContent).toBe('Select');
    expect(element<HTMLButtonElement>('commands').disabled).toBe(true);
  });

  it('holds and releases the shared movement key state for pointer input', () => {
    const harness = setupHarness();
    const up = element<HTMLButtonElement>('up');
    up.setPointerCapture = vi.fn();
    const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true });
    const pointerUp = new Event('pointerup', { bubbles: true });
    Object.defineProperty(pointerDown, 'pointerId', { value: 7 });
    Object.defineProperty(pointerUp, 'pointerId', { value: 7 });

    up.dispatchEvent(pointerDown);
    expect(harness.dispatched).toEqual(['press:ArrowUp']);
    up.dispatchEvent(pointerUp);
    expect(harness.dispatched).toEqual(['press:ArrowUp', 'release:ArrowUp']);
  });

  it('opens available commands as a visual list and runs a selected command', () => {
    const harness = setupHarness();

    element<HTMLButtonElement>('commands').click();
    expect(element<HTMLDialogElement>('commandDialog').open).toBe(true);
    expect(element('commandList').textContent).toContain('Testing');
    expect(element('commandList').textContent).toContain('Test command');

    element('commandList').querySelector<HTMLButtonElement>('button')?.click();
    expect(element<HTMLDialogElement>('commandDialog').open).toBe(false);
    expect(harness.dispatched).toContain('run:test-command');
  });

  it('opens commands from the latest request and ignores stale replies', () => {
    const requests: Array<(commands: import('./mobileController').MobileCommand[]) => void> = [];
    const harness = setupHarness(false, (apply) => requests.push(apply));
    const commands = element<HTMLButtonElement>('commands');
    commands.click();
    commands.click();
    expect(requests).toHaveLength(2);
    requests[0]([{ id: 'stale', label: 'Stale', section: 'Old', tooltip: '', run: vi.fn() }]);
    expect(element<HTMLDialogElement>('commandDialog').open).toBe(false);
    requests[1]([{ id: 'fresh', label: 'Fresh', section: 'Current', tooltip: '', run: vi.fn() }]);
    expect(element<HTMLDialogElement>('commandDialog').open).toBe(true);
    expect(element('commandList').textContent).toContain('Fresh');
    expect(element('commandList').textContent).not.toContain('Stale');
    harness.controller.sync();
    expect(element('commandList').textContent).toContain('Fresh');
  });

  it('does not steal focus or open a menu after the request is canceled by navigation', () => {
    const requests: Array<(commands: import('./mobileController').MobileCommand[]) => void> = [];
    const harness = setupHarness(false, (apply) => requests.push(apply));
    element<HTMLButtonElement>('commands').click();
    harness.setMode('chat');
    harness.controller.sync();
    element('canvas').focus();
    requests[0]([{ id: 'late', label: 'Late', section: 'Old', tooltip: '', run: vi.fn() }]);
    expect(element<HTMLDialogElement>('commandDialog').open).toBe(false);
    expect(document.activeElement).toBe(element('canvas'));
  });

  it('opens selected-user actions from the row even when the dock is disabled', () => {
    const harness = setupHarness();
    harness.setMode('listUsers');
    harness.setSelectedUser('Alex');
    harness.controller.sync();
    const row = element<HTMLButtonElement>('selectedUserRow');
    expect(row.hidden).toBe(false);
    expect(row.textContent).toBe('Alex');
    row.click();
    expect(element<HTMLDialogElement>('commandDialog').open).toBe(true);
    expect(element('commandTitle').textContent).toBe('User actions');
    expect(element('commandList').textContent).toContain('Mute voice for me');
    element('commandList').querySelector<HTMLButtonElement>('button')?.click();
    expect(harness.dispatched).toContain('run:mute-user');
  });

  it('opens selected-user actions with the context-menu pointer gesture', () => {
    const harness = setupHarness();
    harness.setMode('listUsers');
    harness.setSelectedUser('Alex');
    harness.controller.sync();
    const event = new Event('contextmenu', { bubbles: true, cancelable: true });
    element('selectedUserRow').dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(element<HTMLDialogElement>('commandDialog').open).toBe(true);
  });

  it('accepts desktop typing after opening private chat from the context menu with touch controls disabled', () => {
    const harness = setupHarness(true);
    harness.setMode('listUsers');
    harness.setSelectedUser('Alex');
    const enabled = element<HTMLInputElement>('enabled');
    enabled.checked = false;
    enabled.dispatchEvent(new Event('change', { bubbles: true }));
    harness.controller.sync();

    const handleModeInput = vi.fn();
    const documentListeners = vi.spyOn(document, 'addEventListener');
    const windowListeners = vi.spyOn(window, 'addEventListener');
    setupKeyboardInputHandlers({
      dom: {
        canvas: element('canvas'),
        settingsModal: element('settingsModal'),
        settingsButton: element('settingsButton'),
        mobileCommandDialog: element('commandDialog'),
      },
      state: {
        running: true,
        get mode() { return harness.getMode(); },
        keysPressed: {},
        nicknameInput: '',
        cursorPos: 0,
      },
      handleModeInput,
      isTextEditingMode: (mode) => mode === 'chat',
      closeSettings: vi.fn(),
      hasBlockedArrowTeleport: () => false,
      canOpenCommandPaletteInMode: () => false,
      openCommandPalette: vi.fn(),
      onPointerContextMenu: vi.fn(),
      getModeKeyUpTarget: () => null,
      onModeKeyUp: vi.fn(),
      onReleaseAllKeys: vi.fn(),
      pasteIntoActiveTextInput: () => false,
      updateStatus: vi.fn(),
      setReplaceTextOnNextType: vi.fn(),
    });

    try {
      const row = element('selectedUserRow');
      row.focus();
      row.dispatchEvent(new Event('contextmenu', { bubbles: true, cancelable: true }));
      element('commandList').querySelector<HTMLButtonElement>('[data-command-id="message"]')!.click();
      expect(harness.getMode()).toBe('chat');
      expect(document.activeElement).toBe(element('canvas'));
      expect(element('container').classList.contains('hidden')).toBe(true);

      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyH', key: 'h' }));
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', key: 'Enter' }));
      expect(handleModeInput.mock.calls.map(([input]) => input.code)).toEqual(['KeyH', 'Enter']);
    } finally {
      for (const [type, listener, options] of documentListeners.mock.calls) {
        document.removeEventListener(type, listener, options);
      }
      for (const [type, listener, options] of windowListeners.mock.calls) {
        window.removeEventListener(type, listener, options);
      }
      documentListeners.mockRestore();
      windowListeners.mockRestore();
    }
  });

  it.each([
    ['Applications', 'ContextMenu', false],
    ['Shift+F10', 'F10', true],
  ])('opens selected-user actions from the focused row with %s', (_shortcut, code, shiftKey) => {
    const harness = setupHarness();
    harness.setMode('listUsers');
    harness.setSelectedUser('Alex');
    harness.controller.sync();
    const row = element<HTMLButtonElement>('selectedUserRow');
    row.focus();
    const event = new KeyboardEvent('keydown', { code, shiftKey, bubbles: true, cancelable: true });
    row.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(element<HTMLDialogElement>('commandDialog').open).toBe(true);

    const firstAction = element('commandList').querySelector('button')!;
    expect(document.activeElement).toBe(firstAction);
    const followUp = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    firstAction.dispatchEvent(followUp);
    expect(followUp.defaultPrevented).toBe(true);
    expect(element('commandList').querySelector('button')).toBe(firstAction);

    // A new pointer gesture clears any outstanding keyboard request.
    row.dispatchEvent(new KeyboardEvent('keydown', { code, shiftKey, bubbles: true, cancelable: true }));
    firstAction.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 2 }));
    const rightClick = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    firstAction.dispatchEvent(rightClick);
    expect(rightClick.defaultPrevented).toBe(false);
  });

  it('persists dock visibility and expansion choices', () => {
    const harness = setupHarness();
    const enabled = element<HTMLInputElement>('enabled');

    enabled.checked = false;
    enabled.dispatchEvent(new Event('change', { bubbles: true }));
    expect(harness.savedEnabled).toEqual([false]);
    expect(element('container').classList.contains('hidden')).toBe(true);

    element<HTMLButtonElement>('toggle').click();
    expect(harness.savedExpanded).toEqual([false]);
    expect(element<HTMLButtonElement>('toggle').getAttribute('aria-expanded')).toBe('false');
  });
});
