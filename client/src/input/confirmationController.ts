import type { GameMode } from '../state/gameState';
import { YES_NO_OPTIONS } from './yesNoMenu';
import { handleMenuRowKey } from './listController';

export type ConfirmationRequest = {
  prompt: string;
  options?: readonly { id: string; label: string; tooltip?: string }[];
  onConfirm: () => void;
  onCancel: () => void;
};

type ConfirmationDeps = {
  state: { mode: GameMode };
  announceMenuEntry: (title: string, option: string) => void;
  updateStatus: (message: string) => void;
  blip: () => void;
  cancel: () => void;
};

/** Create the shared No/Yes confirmation flow used across features. */
export function createConfirmationController(deps: ConfirmationDeps) {
  let request: ConfirmationRequest | null = null;
  let index = 0;

  function open(next: ConfirmationRequest): void {
    const options = next.options ?? YES_NO_OPTIONS;
    if (options.length === 0) return;
    request = next;
    index = 0;
    deps.state.mode = 'confirmYesNo';
    deps.announceMenuEntry(next.prompt, options[index].label);
  }

  function handleInput(code: string, key: string): void {
    if (!request) {
      deps.state.mode = 'normal';
      return;
    }
    const options: readonly { id: string; label: string; tooltip?: string }[] = request.options ?? YES_NO_OPTIONS;
    if (code === 'Space' && !options[index]?.tooltip) return;
    const control = handleMenuRowKey(code, key, options, index, {
      label: row => row.label, tooltip: row => row.tooltip,
      updateStatus: deps.updateStatus, blip: deps.blip,
    });
    if (control.type === 'move') {
      index = control.index;
      return;
    }
    if (control.type === 'cancel' || control.type === 'select') {
      const active = request;
      const confirmed = control.type === 'select' && options[index].id === 'yes';
      request = null;
      if (confirmed) active.onConfirm();
      else {
        active.onCancel();
        deps.cancel();
      }
    }
  }

  /** Close an owned confirmation without dismissing another feature's request. */
  function close(active: ConfirmationRequest): boolean {
    if (request !== active) return false;
    request = null;
    if (deps.state.mode === 'confirmYesNo') deps.state.mode = 'normal';
    return true;
  }

  return { open, handleInput, close };
}
