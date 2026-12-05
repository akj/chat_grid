import type { GameMode } from '../state/gameState';
import { CLIMBING_KEYS, WALKING_LETTERS } from './movement';
import { isContextMenuShortcut, opensActionMenu, type ModeInput } from './commandTypes';
import { setupGridContextMenu } from './contextMenuController';

type KeyboardControllerDeps = {
  dom: {
    settingsModal: HTMLDivElement;
    settingsButton: HTMLButtonElement;
    mobileCommandDialog: HTMLDialogElement;
    canvas: HTMLCanvasElement;
  };
  state: {
    running: boolean;
    mode: GameMode;
    keysPressed: Record<string, boolean>;
    nicknameInput: string;
    cursorPos: number;
  };
  isTextEditingMode: (mode: GameMode) => boolean;
  closeSettings: () => void;
  hasBlockedArrowTeleport: (code: string, shiftKey: boolean) => boolean;
  handleModeInput: (input: ModeInput) => void;
  canOpenCommandPaletteInMode: (mode: GameMode) => boolean;
  openCommandPalette: () => void;
  onPointerContextMenu: (event: MouseEvent) => void;
  getModeKeyUpTarget: (activeMode: GameMode) => GameMode | null;
  onModeKeyUp: (mode: GameMode, input: Pick<ModeInput, 'code' | 'shiftKey'>) => void;
  onReleaseAllKeys: () => void;
  pasteIntoActiveTextInput: (text: string) => boolean;
  updateStatus: (message: string) => void;
  setReplaceTextOnNextType: (value: boolean) => void;
};

/**
 * Wires global keyboard/paste input handlers and leaves mode-specific behavior to injected callbacks.
 */
export function setupKeyboardInputHandlers(deps: KeyboardControllerDeps): void {
  let internalClipboardText = '';
  const keysDown = new Set<string>();
  const focusShortcutKeysDown = new Set<string>();
  const armContextMenuGuard = setupGridContextMenu(
    deps.dom.canvas,
    () => deps.state.running && deps.canOpenCommandPaletteInMode(deps.state.mode),
    deps.onPointerContextMenu,
  );

  function isTypingKey(code: string): boolean {
    return code.startsWith('Key') || code === 'Space' || code === 'Quote';
  }

  function codeFromKey(key: string, location: number): string | null {
    if (key === 'ContextMenu' || key === 'Apps' || key === 'F10') return key === 'Apps' ? 'ContextMenu' : key;
    if (key === 'Escape' || key === 'Esc') return 'Escape';
    if (key === 'Enter' || key === 'Return') return 'Enter';
    if (key === 'Backspace') return 'Backspace';
    if (key === 'Delete' || key === 'Del') return 'Delete';
    if (key === 'ArrowUp' || key === 'Up') return 'ArrowUp';
    if (key === 'ArrowDown' || key === 'Down') return 'ArrowDown';
    if (key === 'ArrowLeft' || key === 'Left') return 'ArrowLeft';
    if (key === 'ArrowRight' || key === 'Right') return 'ArrowRight';
    if (key === 'Home') return 'Home';
    if (key === 'End') return 'End';
    if (key === 'PageUp') return 'PageUp';
    if (key === 'PageDown') return 'PageDown';
    if (key === 'Tab') return 'Tab';
    if (key === ' ' || key === 'Spacebar') return 'Space';
    if (key.length === 1) {
      if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
      if (/^[0-9]$/.test(key)) return `Digit${key}`;
      if (key === '!') return 'Digit1';
      if (key === '@') return 'Digit2';
      if (key === '#') return 'Digit3';
      if (key === '$') return 'Digit4';
      if (key === '%') return 'Digit5';
      if (key === '^') return 'Digit6';
      if (key === '&') return 'Digit7';
      if (key === '*') return 'Digit8';
      if (key === '(') return 'Digit9';
      if (key === ')') return 'Digit0';
      if (key === '+' && location === 3) return 'NumpadAdd';
      if (key === '-' && location === 3) return 'NumpadSubtract';
      if (key === '+' || key === '=') return 'Equal';
      if (key === '-' || key === '_') return 'Minus';
      if (key === '/' || key === '?') return 'Slash';
      if (key === ',' || key === '<') return 'Comma';
      if (key === '.' || key === '>') return 'Period';
      if (key === ';' || key === ':') return 'Semicolon';
      if (key === "'" || key === '"') return 'Quote';
      if (key === '[' || key === '{') return 'BracketLeft';
      if (key === ']' || key === '}') return 'BracketRight';
      if (key === '\\' || key === '|') return 'Backslash';
    }
    return null;
  }

  function normalizeInputCode(event: KeyboardEvent): string {
    if (event.code && event.code !== 'Unidentified') {
      return event.code;
    }
    return codeFromKey(event.key, event.location) ?? event.code ?? '';
  }

  document.addEventListener('keydown', (event) => {
    const code = normalizeInputCode(event);
    if (!code) return;
    const hasShortcutModifier = event.ctrlKey || event.metaKey;
    const settingsOpen = !deps.dom.settingsModal.classList.contains('hidden');

    if (focusShortcutKeysDown.has(code)) {
      event.preventDefault();
      return;
    }

    if (event.altKey && !hasShortcutModifier && !event.shiftKey && !event.getModifierState('AltGraph')
      && !event.isComposing && !event.defaultPrevented && !settingsOpen && !deps.dom.mobileCommandDialog.open) {
      const target = code === 'KeyS' ? deps.dom.settingsButton
        : code === 'Digit1' && deps.state.running ? deps.dom.canvas : null;
      if (target) {
        event.preventDefault();
        if (!event.repeat) {
          focusShortcutKeysDown.add(code);
          target.focus();
        }
        return;
      }
    }

    const input: ModeInput = {
      code,
      key: event.key,
      ctrlKey: hasShortcutModifier,
      shiftKey: event.shiftKey,
    };

    if (settingsOpen && code === 'Escape') {
      deps.closeSettings();
      return;
    }

    if (!deps.state.running) return;
    if (document.activeElement !== deps.dom.canvas) return;
    if (event.altKey) return;
    if (hasShortcutModifier && !deps.isTextEditingMode(deps.state.mode)) return;
    if (deps.hasBlockedArrowTeleport(code, event.shiftKey)) {
      event.preventDefault();
      return;
    }

    const isNativePasteShortcut = hasShortcutModifier && deps.isTextEditingMode(deps.state.mode) && code === 'KeyV';
    if ((deps.state.mode !== 'normal' || !code.startsWith('Arrow')) && !isNativePasteShortcut) {
      event.preventDefault();
    }

    if (hasShortcutModifier && deps.isTextEditingMode(deps.state.mode)) {
      if (code === 'KeyV') {
        return;
      }
      if (code === 'KeyC') {
        const text = deps.state.nicknameInput;
        internalClipboardText = text;
        void navigator.clipboard?.writeText(text).catch(() => undefined);
        deps.updateStatus('copied');
        return;
      }
      if (code === 'KeyX') {
        const text = deps.state.nicknameInput;
        internalClipboardText = text;
        void navigator.clipboard?.writeText(text).catch(() => undefined);
        deps.state.nicknameInput = '';
        deps.state.cursorPos = 0;
        deps.setReplaceTextOnNextType(false);
        deps.updateStatus('cut');
        return;
      }
    }

    const isAudioToggle = deps.state.mode === 'normal' && /^Digit[1-4]$/.test(code);
    if (isAudioToggle && event.repeat) return;
    if ((isTypingKey(code) || isAudioToggle) && keysDown.has(code)) return;
    const freshPress = !event.repeat && !keysDown.has(code);
    keysDown.add(code);

    const opensCommandPalette =
      deps.canOpenCommandPaletteInMode(deps.state.mode) &&
      opensActionMenu(code, event.shiftKey);
    if (opensCommandPalette) {
      if (isContextMenuShortcut(code, event.shiftKey)) armContextMenuGuard();
      deps.openCommandPalette();
      deps.state.keysPressed[code] = true;
      return;
    }

    const walkingAlias = WALKING_LETTERS.has(code);
    const startedInNormal = deps.state.mode === 'normal';
    const canWalk = startedInNormal && !event.shiftKey && !hasShortcutModifier;
    deps.handleModeInput(input);
    if (CLIMBING_KEYS.has(code)) {
      // Page keys climb only from a fresh press in normal mode. A page jump held in a menu,
      // or one that closes the menu, stays in the menu.
      if (freshPress) deps.state.keysPressed[code] = startedInNormal && deps.state.mode === 'normal';
      return;
    }
    deps.state.keysPressed[code] = !walkingAlias || (canWalk && deps.state.mode === 'normal');
  });

  document.addEventListener('keyup', (event) => {
    const code = normalizeInputCode(event);
    if (focusShortcutKeysDown.delete(code)) return;
    keysDown.delete(code);
    const keyUpMode = deps.getModeKeyUpTarget(deps.state.mode);
    if (code && keyUpMode) {
      deps.onModeKeyUp(keyUpMode, {
        code,
        shiftKey: event.shiftKey,
      });
    }
    if (code) {
      deps.state.keysPressed[code] = false;
    }
    if (event.code && event.code !== code) {
      deps.state.keysPressed[event.code] = false;
    }
  });

  function releaseAllKeys(): void {
    keysDown.clear();
    focusShortcutKeysDown.clear();
    for (const code of Object.keys(deps.state.keysPressed)) {
      deps.state.keysPressed[code] = false;
    }
    deps.onReleaseAllKeys();
  }

  window.addEventListener('blur', releaseAllKeys);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) releaseAllKeys();
  });

  document.addEventListener('paste', (event) => {
    if (document.activeElement !== deps.dom.canvas) return;
    if (!deps.state.running) return;
    const pasted = event.clipboardData?.getData('text') ?? internalClipboardText;
    if (!deps.pasteIntoActiveTextInput(pasted)) return;
    event.preventDefault();
    deps.updateStatus('pasted');
  });
}
