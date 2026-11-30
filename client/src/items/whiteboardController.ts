import type { ConfirmationRequest } from '../input/confirmationController';
import type { CommandDescriptor, ModeInput } from '../input/commandTypes';
import { getEditSessionAction } from '../input/editSession';
import { handleMenuRowKey } from '../input/listController';
import type { MobileTextEntry } from '../input/mobileController';
import type { IncomingMessage, OutgoingMessage } from '../network/protocol';
import { itemOccupiesPosition, type GameState } from '../state/gameState';

type Entry = { id: string; text: string };
type Deps = {
  state: GameState;
  send: (message: OutgoingMessage) => void;
  confirm: (request: ConfirmationRequest) => void;
  closeConfirmation: (request: ConfirmationRequest) => boolean;
  status: (text: string) => void;
  blip: () => void;
  cancel: () => void;
  applyTextInputEdit: (code: string, key: string, maxLength: number, ctrlKey: boolean) => void;
  setReplaceTextOnNextType: (value: boolean) => void;
};

/** Read and contribute to a server-owned board through the shared controls. */
export function createWhiteboardController(deps: Deps) {
  let itemId: string | null = null;
  let index = 0;
  let selectedId: string | null = null;
  let requestSequence = 0;
  let pending: { requestId: string; action: 'add' | 'remove'; text?: string } | null = null;
  let confirmation: ConfirmationRequest | null = null;

  function entries(): Entry[] {
    const value = deps.state.items.get(itemId ?? '')?.params.entries;
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is Entry => typeof entry === 'object' && entry !== null
      && typeof entry.id === 'string' && typeof entry.text === 'string');
  }

  function reset(): void {
    if (confirmation) deps.closeConfirmation(confirmation);
    confirmation = null;
    itemId = null;
    selectedId = null;
    pending = null;
  }

  function currentEntry(): Entry | undefined {
    return entries().find((entry) => entry.id === selectedId);
  }

  function readCurrent(prefix = ''): void {
    const list = entries();
    index = Math.min(index, Math.max(0, list.length - 1));
    const entry = currentEntry() ?? list[index];
    selectedId = entry?.id ?? null;
    deps.status(prefix + (entry ? entry.text : 'The whiteboard is empty. Use Shift+Enter or Commands to add a message.'));
  }

  function read(): void {
    if (!itemId) { deps.state.mode = 'normal'; return; }
    deps.state.mode = 'whiteboardRead';
    readCurrent();
  }

  function add(): void {
    if (!itemId) { deps.state.mode = 'normal'; return; }
    if (pending) return;
    deps.state.mode = 'whiteboardEdit';
    deps.state.nicknameInput = '';
    deps.state.cursorPos = 0;
    deps.setReplaceTextOnNextType(false);
    deps.status('Add message. Up to 255 characters. Enter to add, Escape to cancel.');
  }

  function submit(action: 'add' | 'remove', values: { text?: string; entryId?: string }): void {
    if (!itemId || pending) return;
    const requestId = `whiteboard-${++requestSequence}`;
    pending = { requestId, action, text: values.text };
    deps.send({ type: 'whiteboard_action', itemId, requestId, action, ...values });
  }

  function remove(boardId: string, entryId: string): void {
    if (boardId !== itemId || !deps.state.items.has(boardId)) { deps.state.mode = 'normal'; return; }
    const entry = entries().find((value) => value.id === entryId);
    if (!entry) {
      deps.state.mode = 'whiteboardRead';
      deps.status('That message was removed. Read another message before choosing Remove.');
      return;
    }
    if (pending) return;
    confirmation = {
      prompt: `Remove message ${entry.text}?`,
      onConfirm: () => {
        confirmation = null;
        if (boardId !== itemId || !deps.state.items.has(boardId)) { deps.state.mode = 'normal'; return; }
        deps.state.mode = 'whiteboardRead';
        submit('remove', { entryId: entry.id });
      },
      onCancel: () => { confirmation = null; read(); },
    };
    deps.confirm(confirmation);
  }

  function open(id: string, mode: 'read' | 'add'): void {
    reset();
    itemId = id;
    index = 0;
    if (mode === 'add') add();
    else read();
  }

  function result(message: Extract<IncomingMessage, { type: 'whiteboard_result' }>): void {
    if (message.itemId !== itemId || message.requestId !== pending?.requestId) return;
    const submitted = pending;
    pending = null;
    if (!message.ok) {
      deps.status(message.message);
      deps.cancel();
      return;
    }
    if (submitted.action === 'add' && deps.state.nicknameInput.trim() !== submitted.text) {
      deps.status(message.message);
      return;
    }
    if (submitted.action === 'add') {
      deps.state.nicknameInput = '';
      deps.state.cursorPos = 0;
    }
    deps.state.mode = 'whiteboardRead';
    deps.status(message.message);
  }

  function reconcile(): void {
    if (!itemId) return;
    const item = deps.state.items.get(itemId);
    const player = deps.state.player;
    if (item?.type === 'whiteboard' && (item.carrierId === player.id || (!item.carrierId && itemOccupiesPosition(item, player.x, player.y, player.z)))) return;
    const ownedMode = deps.state.mode === 'whiteboardRead' || deps.state.mode === 'whiteboardEdit'
      || deps.state.mode === 'commandPalette' || confirmation !== null;
    reset();
    if (ownedMode) {
      deps.state.mode = 'normal';
      deps.state.nicknameInput = '';
      deps.state.cursorPos = 0;
      deps.status('The whiteboard is no longer available here.');
    }
  }

  function handleInput(mode: string, input: ModeInput): boolean {
    if (mode === 'whiteboardEdit') {
      const action = getEditSessionAction(input.code);
      if (action === 'cancel') {
        pending = null;
        deps.state.nicknameInput = '';
        deps.state.cursorPos = 0;
        read();
        deps.cancel();
      } else if (action === 'submit') {
        const text = deps.state.nicknameInput.trim();
        if (!text) deps.status('Enter a message.');
        else submit('add', { text });
      } else if (!pending) deps.applyTextInputEdit(input.code, input.key, 255, input.ctrlKey);
      return true;
    }
    if (mode !== 'whiteboardRead') return false;
    if (input.code === 'Escape') {
      reset();
      deps.state.mode = 'normal';
      deps.cancel();
      return true;
    }
    if (input.code === 'Enter' && input.shiftKey) {
      add();
      return true;
    }
    const list = entries();
    const selectedIndex = list.findIndex((entry) => entry.id === selectedId);
    index = selectedIndex >= 0 ? selectedIndex : Math.min(index - 1, list.length - 1);
    const code = input.code === 'Enter' ? 'ArrowDown' : input.code;
    const control = handleMenuRowKey(code, input.key, list, index, {
      label: (entry) => entry.text,
      tooltip: () => 'Enter or Down reads the next message. Up reads the previous message. Shift+Enter adds a message. Commands offers Add message and Remove current message.',
      updateStatus: deps.status,
      blip: deps.blip,
    });
    if (control.type === 'move') {
      index = control.index;
      selectedId = list[index].id;
    } else if (!list.length && input.code === 'Enter') readCurrent();
    return true;
  }

  function commands(): Array<CommandDescriptor & { run: () => void }> {
    if (!itemId) return [];
    const boardId = itemId;
    const entryId = selectedId;
    return [{
      id: 'whiteboardAdd', label: 'Add message', shortcut: 'Shift+Enter', section: 'Whiteboard',
      tooltip: 'Add a message of up to 255 characters to this whiteboard.', run: add,
    }, ...entryId ? [{
      id: 'whiteboardRemove', label: 'Remove current message', shortcut: '', section: 'Whiteboard',
      tooltip: 'Remove the message you are reading after confirmation.', run: () => remove(boardId, entryId),
    }] : []];
  }

  function textEntry(): MobileTextEntry | null {
    if (deps.state.mode !== 'whiteboardEdit') return null;
    return { label: 'Whiteboard message', value: deps.state.nicknameInput, maxLength: 255, inputMode: 'text', submitLabel: 'Add message' };
  }

  return { open, result, reset, reconcile, handleInput, commands, textEntry };
}
