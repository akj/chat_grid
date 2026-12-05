// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setupKeyboardInputHandlers } from './keyboardController';
import type { GameMode } from '../state/gameState';

afterEach(() => vi.restoreAllMocks());

function setUpKeyboardDom() {
  document.body.innerHTML = `
    <button id="settings">Settings</button>
    <div class="hidden" role="dialog"><button>Close</button></div>
    <dialog><button>Close</button></dialog>
    <canvas tabindex="0"></canvas>
    <input aria-label="Username">
  `;
  return {
    settingsButton: document.querySelector<HTMLButtonElement>('#settings')!,
    settingsModal: document.querySelector('div')!,
    mobileCommandDialog: document.querySelector('dialog')!,
    canvas: document.querySelector('canvas')!,
  };
}

describe('page focus shortcuts', () => {
  it('focuses the connected grid or Settings without forwarding game keys or activating the button', () => {
    const dom = setUpKeyboardDom();
    const input = document.querySelector('input')!;
    const state = {
      running: false, mode: 'chat' as GameMode, keysPressed: {}, nicknameInput: '', cursorPos: 0,
    };
    const handleModeInput = vi.fn();
    const onModeKeyUp = vi.fn();
    const openSettings = vi.fn();
    dom.settingsButton.addEventListener('click', openSettings);
    const listeners = vi.spyOn(document, 'addEventListener');
    const windowListeners = vi.spyOn(window, 'addEventListener');
    setupKeyboardInputHandlers({
      dom, state, handleModeInput, onModeKeyUp,
      isTextEditingMode: () => true,
      closeSettings: vi.fn(), hasBlockedArrowTeleport: () => false,
      canOpenCommandPaletteInMode: () => false, openCommandPalette: vi.fn(),
      onPointerContextMenu: vi.fn(), getModeKeyUpTarget: () => 'pianoUse', onReleaseAllKeys: vi.fn(),
      pasteIntoActiveTextInput: () => false, updateStatus: vi.fn(), setReplaceTextOnNextType: vi.fn(),
    });

    const key = (type: 'keydown' | 'keyup', code: string, options: KeyboardEventInit = {}) =>
      document.activeElement!.dispatchEvent(new KeyboardEvent(type, {
        bubbles: true, cancelable: true, code, altKey: true, ...options,
      }));

    try {
      input.focus();
      expect(key('keydown', 'Digit1')).toBe(true);
      expect(document.activeElement).toBe(input);
      expect(key('keydown', 'KeyS')).toBe(false);
      expect(document.activeElement).toBe(dom.settingsButton);
      key('keyup', 'KeyS');

      state.running = true;
      expect(key('keydown', 'Digit1')).toBe(false);
      expect(document.activeElement).toBe(dom.canvas);
      expect(key('keydown', 'Digit1', { altKey: false, repeat: true })).toBe(false);
      key('keyup', 'Digit1', { altKey: false });
      expect(key('keydown', 'KeyS')).toBe(false);
      expect(document.activeElement).toBe(dom.settingsButton);
      key('keyup', 'KeyS', { altKey: false });

      for (const modal of [dom.settingsModal, dom.mobileCommandDialog]) {
        dom.settingsModal.classList.toggle('hidden', modal !== dom.settingsModal);
        dom.mobileCommandDialog.open = modal === dom.mobileCommandDialog;
        const close = modal.querySelector('button')!;
        close.focus();
        expect(key('keydown', 'Digit1')).toBe(true);
        expect(key('keydown', 'KeyS')).toBe(true);
        expect(document.activeElement).toBe(close);
      }
      dom.mobileCommandDialog.open = false;

      input.focus();
      for (const options of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { modifierAltGraph: true }, { isComposing: true }]) {
        expect(key('keydown', 'Digit1', options)).toBe(true);
        expect(key('keydown', 'KeyS', options)).toBe(true);
        expect(document.activeElement).toBe(input);
      }
      expect(handleModeInput).not.toHaveBeenCalled();
      expect(onModeKeyUp).not.toHaveBeenCalled();
      expect(openSettings).not.toHaveBeenCalled();
    } finally {
      for (const [type, listener, options] of listeners.mock.calls) {
        document.removeEventListener(type, listener, options);
      }
      for (const [type, listener, options] of windowListeners.mock.calls) {
        window.removeEventListener(type, listener, options);
      }
    }
  });
});

describe('keyboard context menu requests', () => {
  it.each([
    ['ContextMenu', false],
    ['F10', true],
  ])('handles %s while preserving the next pointer gesture', (code, shiftKey) => {
    const dom = setUpKeyboardDom();
    const { canvas } = dom;
    canvas.focus();
    const state = {
      running: true, mode: 'normal' as GameMode, keysPressed: {}, nicknameInput: '', cursorPos: 0,
    };
    const openCommandPalette = vi.fn(() => { state.mode = 'commandPalette'; });
    const onPointerContextMenu = vi.fn();
    const listeners = vi.spyOn(document, 'addEventListener');
    const windowListeners = vi.spyOn(window, 'addEventListener');
    setupKeyboardInputHandlers({
      dom,
      state, openCommandPalette, onPointerContextMenu,
      handleModeInput: vi.fn(), isTextEditingMode: () => false,
      closeSettings: vi.fn(), hasBlockedArrowTeleport: () => false,
      canOpenCommandPaletteInMode: (mode) => mode === 'normal' || mode === 'commandPalette',
      getModeKeyUpTarget: () => null, onModeKeyUp: vi.fn(), onReleaseAllKeys: vi.fn(),
      pasteIntoActiveTextInput: () => false, updateStatus: vi.fn(), setReplaceTextOnNextType: vi.fn(),
    });
    const shortcut = () => canvas.dispatchEvent(new KeyboardEvent('keydown', { code, shiftKey, bubbles: true, cancelable: true }));
    const contextMenu = () => canvas.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    try {
      expect(shortcut()).toBe(false);
      expect(openCommandPalette).toHaveBeenCalledOnce();
      expect(contextMenu()).toBe(false);
      expect(onPointerContextMenu).not.toHaveBeenCalled();

      expect(shortcut()).toBe(false);
      canvas.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 2 }));
      expect(contextMenu()).toBe(true);
      expect(onPointerContextMenu).toHaveBeenCalledOnce();
    } finally {
      for (const [type, listener, options] of listeners.mock.calls) {
        document.removeEventListener(type, listener, options);
      }
      for (const [type, listener, options] of windowListeners.mock.calls) {
        window.removeEventListener(type, listener, options);
      }
    }
  });
});

describe('audio shortcut key repeat', () => {
  it('toggles once per press while preserving arrows and numeric text repeat', () => {
    const dom = setUpKeyboardDom();
    const { canvas } = dom;
    canvas.focus();
    const state = {
      running: true, mode: 'normal' as GameMode, keysPressed: {}, nicknameInput: '', cursorPos: 0,
    };
    const handleModeInput = vi.fn();
    const listeners = vi.spyOn(document, 'addEventListener');
    const windowListeners = vi.spyOn(window, 'addEventListener');
    setupKeyboardInputHandlers({
      dom,
      state, handleModeInput,
      isTextEditingMode: (mode) => mode === 'chat',
      closeSettings: vi.fn(), hasBlockedArrowTeleport: () => false,
      canOpenCommandPaletteInMode: () => false, openCommandPalette: vi.fn(),
      onPointerContextMenu: vi.fn(),
      getModeKeyUpTarget: () => null, onModeKeyUp: vi.fn(), onReleaseAllKeys: vi.fn(),
      pasteIntoActiveTextInput: () => false, updateStatus: vi.fn(), setReplaceTextOnNextType: vi.fn(),
    });
    const key = (type: string, code: string, shiftKey = false, repeat = false) => {
      document.dispatchEvent(new KeyboardEvent(type, { code, key: code === 'Digit4' ? '$' : code, shiftKey, repeat }));
    };
    try {
      for (const code of ['Digit1', 'Digit2', 'Digit3', 'Digit4']) {
        handleModeInput.mockClear();
        key('keydown', code, true);
        key('keydown', code, true, true);
        key('keydown', code, true);
        expect(handleModeInput).toHaveBeenCalledTimes(1);
        key('keyup', code, true);
        key('keydown', code, true);
        expect(handleModeInput).toHaveBeenCalledTimes(2);
        key('keyup', code, true);
      }
      handleModeInput.mockClear();
      key('keydown', 'ArrowUp');
      key('keydown', 'ArrowUp', false, true);
      expect(handleModeInput).toHaveBeenCalledTimes(2);
      key('keyup', 'ArrowUp');
      handleModeInput.mockClear();
      key('keydown', 'Quote');
      state.mode = 'chat';
      key('keydown', 'Quote', false, true);
      expect(handleModeInput).toHaveBeenCalledTimes(1);
      key('keyup', 'Quote');
      key('keydown', 'Quote');
      expect(handleModeInput).toHaveBeenCalledTimes(2);
      key('keyup', 'Quote');
      handleModeInput.mockClear();
      state.mode = 'chat';
      key('keydown', 'Digit4');
      key('keydown', 'Digit4', false, true);
      expect(handleModeInput).toHaveBeenCalledTimes(2);
    } finally {
      for (const [type, listener, options] of listeners.mock.calls) {
        document.removeEventListener(type, listener, options);
      }
      for (const [type, listener, options] of windowListeners.mock.calls) {
        window.removeEventListener(type, listener, options);
      }
    }
  });
});

describe('held keys after focus loss', () => {
  it('releases held keys when the window blurs or the tab is hidden', () => {
    const dom = setUpKeyboardDom();
    const { canvas } = dom;
    canvas.focus();
    const state = {
      running: true, mode: 'normal' as GameMode, keysPressed: {} as Record<string, boolean>, nicknameInput: '', cursorPos: 0,
    };
    const onReleaseAllKeys = vi.fn();
    const handleModeInput = vi.fn();
    const listeners = vi.spyOn(document, 'addEventListener');
    const windowListeners = vi.spyOn(window, 'addEventListener');
    setupKeyboardInputHandlers({
      dom,
      state, handleModeInput,
      isTextEditingMode: () => false,
      closeSettings: vi.fn(), hasBlockedArrowTeleport: () => false,
      canOpenCommandPaletteInMode: () => false, openCommandPalette: vi.fn(),
      onPointerContextMenu: vi.fn(),
      getModeKeyUpTarget: () => null, onModeKeyUp: vi.fn(), onReleaseAllKeys,
      pasteIntoActiveTextInput: () => false, updateStatus: vi.fn(), setReplaceTextOnNextType: vi.fn(),
    });
    const hidden = vi.spyOn(document, 'hidden', 'get');
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', key: 'ArrowUp' }));
      expect(state.keysPressed.ArrowUp).toBe(true);
      window.dispatchEvent(new Event('blur'));
      expect(state.keysPressed.ArrowUp).toBe(false);
      expect(onReleaseAllKeys).toHaveBeenCalledTimes(1);

      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', key: 'ArrowUp' }));
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(state.keysPressed.ArrowUp).toBe(true);
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(state.keysPressed.ArrowUp).toBe(false);
      expect(onReleaseAllKeys).toHaveBeenCalledTimes(2);

      for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) {
        document.dispatchEvent(new KeyboardEvent('keydown', { code, key: code.slice(-1).toLowerCase() }));
        expect(state.keysPressed[code]).toBe(true);
        document.dispatchEvent(new KeyboardEvent('keyup', { code }));
        expect(state.keysPressed[code]).toBe(false);
        document.dispatchEvent(new KeyboardEvent('keydown', { code, shiftKey: true }));
        expect(state.keysPressed[code]).toBe(false);
        document.dispatchEvent(new KeyboardEvent('keyup', { code }));
      }
      state.mode = 'chat';
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', key: 'd' }));
      expect(state.keysPressed.KeyD).toBe(false);
      state.mode = 'normal';
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', key: 'd', repeat: true }));
      expect(state.keysPressed.KeyD).toBe(false);
      document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyD' }));
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', key: 'd' }));
      expect(state.keysPressed.KeyD).toBe(true);
      window.dispatchEvent(new Event('blur'));
      expect(state.keysPressed.KeyD).toBe(false);

      // A page key held in a menu keeps repeating there and does not climb once the menu closes.
      state.mode = 'listItems';
      handleModeInput.mockClear();
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'PageDown', key: 'PageDown' }));
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'PageDown', key: 'PageDown', repeat: true }));
      expect(handleModeInput).toHaveBeenCalledTimes(2);
      expect(state.keysPressed.PageDown).toBe(false);
      state.mode = 'normal';
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'PageDown', key: 'PageDown', repeat: true }));
      expect(state.keysPressed.PageDown).toBe(false);
      // Some environments repeat without the repeat flag; the key is still down, so it stays disarmed.
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'PageDown', key: 'PageDown' }));
      expect(state.keysPressed.PageDown).toBe(false);
      document.dispatchEvent(new KeyboardEvent('keyup', { code: 'PageDown' }));
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'PageDown', key: 'PageDown' }));
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'PageDown', key: 'PageDown', repeat: true }));
      expect(state.keysPressed.PageDown).toBe(true);
      document.dispatchEvent(new KeyboardEvent('keyup', { code: 'PageDown' }));
      expect(state.keysPressed.PageDown).toBe(false);

      // A page key that itself closes a stale menu does not climb either.
      state.mode = 'listItems';
      handleModeInput.mockImplementationOnce(() => { state.mode = 'normal'; });
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'PageUp', key: 'PageUp' }));
      expect(state.mode).toBe('normal');
      expect(state.keysPressed.PageUp).toBe(false);
      document.dispatchEvent(new KeyboardEvent('keyup', { code: 'PageUp' }));
    } finally {
      for (const [type, listener, options] of listeners.mock.calls) {
        document.removeEventListener(type, listener, options);
      }
      for (const [type, listener, options] of windowListeners.mock.calls) {
        window.removeEventListener(type, listener, options);
      }
    }
  });
});
