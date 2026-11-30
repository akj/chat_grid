import { getItemInteractionMetadata } from './itemRegistry';
import type { ConfirmationRequest } from '../input/confirmationController';
import type { CommandDescriptor, ModeInput } from '../input/commandTypes';
import { getEditSessionAction } from '../input/editSession';
import { handleMenuRowKey } from '../input/listController';
import type { MobileTextEntry } from '../input/mobileController';
import type { IncomingMessage, OutgoingMessage } from '../network/protocol';
import { itemOccupiesPosition, type GameState } from '../state/gameState';

type Entry = { id: string; text: string };
type BoardCommand = CommandDescriptor & { run: () => void };
type Deps = {
  state: Pick<GameState, 'mode' | 'items' | 'nicknameInput' | 'cursorPos'> & {
    player: Pick<GameState['player'], 'id' | 'x' | 'y' | 'z'>;
  };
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
  const maxEntries = () => getItemInteractionMetadata('whiteboard').maxEntries ?? 0;
  const maxMessageLength = () => getItemInteractionMetadata('whiteboard').maxMessageLength ?? 0;
  let itemId: string | null = null;
  let index = 0;
  let selectedId: string | null = null;
  let requestSequence = 0;
  let pending: { requestId: string; action: 'add' | 'replace' | 'remove'; text?: string } | null = null;
  let confirmation: ConfirmationRequest | null = null;
  let editingEntry: Entry | null = null;
  let actionCommands: BoardCommand[] = [];
  let actionIndex = 0;

  function entries(): Entry[] {
    const value = deps.state.items.get(itemId ?? '')?.params.entries;
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is Entry => typeof entry === 'object' && entry !== null
      && typeof entry.id === 'string' && typeof entry.text === 'string');
  }

  function rows(): Entry[] {
    const list = entries();
    return list.length < maxEntries() ? [...list, { id: '', text: 'Add message' }] : list;
  }

  function reset(): void {
    if (confirmation) deps.closeConfirmation(confirmation);
    confirmation = null;
    itemId = null;
    selectedId = null;
    pending = null;
    editingEntry = null;
    actionCommands = [];
  }

  function readCurrent(prefix = ''): void {
    const list = rows();
    const selectedIndex = list.findIndex((entry) => entry.id === selectedId);
    index = selectedIndex >= 0 ? selectedIndex : Math.min(index, list.length - 1);
    selectedId = list[index]?.id ?? null;
    deps.status(prefix + (list[index]?.text ?? 'The whiteboard is empty.'));
  }

  function read(): void {
    if (!itemId) { deps.state.mode = 'normal'; return; }
    deps.state.mode = 'whiteboardRead';
    readCurrent();
  }

  function edit(entry: Entry | null): void {
    if (maxEntries() <= 0 || maxMessageLength() <= 0) {
      deps.state.mode = 'whiteboardRead';
      deps.status('The server did not provide whiteboard writing limits.');
      return;
    }
    if (!itemId) { deps.state.mode = 'normal'; return; }
    if (pending) return;
    if (!entry && entries().length >= maxEntries()) {
      deps.state.mode = 'whiteboardRead';
      readCurrent('The whiteboard is full. Erase a message to make room. ');
      return;
    }
    editingEntry = entry ? { ...entry } : null;
    deps.state.mode = 'whiteboardEdit';
    deps.state.nicknameInput = entry?.text ?? '';
    deps.state.cursorPos = deps.state.nicknameInput.length;
    deps.setReplaceTextOnNextType(false);
    deps.status(`${entry ? 'Replace' : 'Add'} message. Up to ${maxMessageLength()} characters. Enter to save, Escape to cancel.`);
  }

  function add(): void { edit(null); }

  function submit(action: 'add' | 'replace' | 'remove', values: { text?: string; entryId?: string; expectedText?: string }): void {
    if (!itemId || pending) return;
    const requestId = `whiteboard-${++requestSequence}`;
    pending = { requestId, action, text: values.text };
    deps.send({ type: 'whiteboard_action', itemId, requestId, action, ...values });
  }

  function findEntry(boardId: string, entryId: string): Entry | undefined {
    if (boardId !== itemId || !deps.state.items.has(boardId)) {
      deps.state.mode = 'normal';
      return;
    }
    const entry = entries().find((value) => value.id === entryId);
    if (!entry) {
      deps.state.mode = 'whiteboardRead';
      deps.status('That message was erased. Read another message before choosing an action.');
    }
    return entry;
  }

  function remove(boardId: string, entryId: string): void {
    const entry = findEntry(boardId, entryId);
    if (!entry || pending) return;
    confirmation = {
      prompt: `Erase message ${entry.text}?`,
      onConfirm: () => {
        confirmation = null;
        if (boardId !== itemId || !deps.state.items.has(boardId)) { deps.state.mode = 'normal'; return; }
        deps.state.mode = 'whiteboardRead';
        submit('remove', { entryId: entry.id, expectedText: entry.text });
      },
      onCancel: () => { confirmation = null; read(); },
    };
    deps.confirm(confirmation);
  }

  function messageCommands(boardId: string, entryId: string): BoardCommand[] {
    return [{
      id: 'whiteboardReplace', label: 'Replace message', shortcut: '', section: 'Whiteboard',
      tooltip: `Replace this message with up to ${maxMessageLength()} characters.`, run: () => {
        const entry = findEntry(boardId, entryId);
        if (entry) edit(entry);
      },
    }, {
      id: 'whiteboardRemove', label: 'Erase message', shortcut: '', section: 'Whiteboard',
      tooltip: 'Erase the selected message after confirmation.', run: () => remove(boardId, entryId),
    }];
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
    if (submitted.action !== 'remove' && deps.state.nicknameInput.trim() !== submitted.text) {
      deps.status(message.message);
      return;
    }
    if (submitted.action !== 'remove') {
      deps.state.nicknameInput = '';
      deps.state.cursorPos = 0;
      editingEntry = null;
    }
    deps.state.mode = 'whiteboardRead';
    if (submitted.action === 'add') {
      selectedId = entries().length < maxEntries() ? '' : selectedId;
      readCurrent(`${message.message} `);
    } else if (submitted.action === 'remove') readCurrent(`${message.message} `);
    else deps.status(message.message);
  }

  function reconcile(): void {
    if (!itemId) return;
    const item = deps.state.items.get(itemId);
    const player = deps.state.player;
    if (item?.type === 'whiteboard' && (item.carrierId === player.id || (!item.carrierId && itemOccupiesPosition(item, player.x, player.y, player.z)))) return;
    const ownedMode = deps.state.mode === 'whiteboardRead' || deps.state.mode === 'whiteboardEdit'
      || deps.state.mode === 'whiteboardActions' || deps.state.mode === 'commandPalette' || confirmation !== null;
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
        editingEntry = null;
        deps.state.nicknameInput = '';
        deps.state.cursorPos = 0;
        read();
        deps.cancel();
      } else if (action === 'submit') {
        const text = deps.state.nicknameInput.trim();
        if (!text) deps.status('Enter a message.');
        else if (editingEntry) submit('replace', { text, entryId: editingEntry.id, expectedText: editingEntry.text });
        else submit('add', { text });
      } else if (!pending) deps.applyTextInputEdit(input.code, input.key, maxMessageLength(), input.ctrlKey);
      return true;
    }
    if (mode === 'whiteboardActions') {
      const control = handleMenuRowKey(input.code, input.key, actionCommands, actionIndex, {
        label: (command) => command.label, tooltip: (command) => command.tooltip,
        updateStatus: deps.status, blip: deps.blip,
      });
      if (control.type === 'move') actionIndex = control.index;
      else if (control.type === 'select') actionCommands[actionIndex]?.run();
      else if (control.type === 'cancel') read();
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
    const list = rows();
    const selectedIndex = list.findIndex((entry) => entry.id === selectedId);
    const control = handleMenuRowKey(input.code, input.key, list, selectedIndex >= 0 ? selectedIndex : index - 1, {
      label: (entry) => entry.text,
      tooltip: (entry) => entry.id ? 'Enter offers Replace message and Erase message. Up and Down browse. Shift+Enter adds a message when there is room.' : `Enter adds a message of up to ${maxMessageLength()} characters.`,
      updateStatus: deps.status,
      blip: deps.blip,
    });
    if (control.type === 'move') {
      index = control.index;
      selectedId = list[index].id;
    } else if (control.type === 'select') {
      if (selectedId === '') add();
      else if (itemId && selectedId && findEntry(itemId, selectedId)) {
        actionCommands = messageCommands(itemId, selectedId);
        actionIndex = 0;
        deps.state.mode = 'whiteboardActions';
        deps.status(actionCommands[0].label);
      }
    }
    return true;
  }

  function commands(): BoardCommand[] {
    if (!itemId) return [];
    if (deps.state.mode === 'whiteboardActions') return actionCommands;
    const commands: BoardCommand[] = [];
    if (entries().length < maxEntries()) commands.push({
      id: 'whiteboardAdd', label: 'Add message', shortcut: 'Shift+Enter', section: 'Whiteboard',
      tooltip: `Add a message of up to ${maxMessageLength()} characters to this whiteboard.`, run: add,
    });
    if (selectedId) commands.push(...messageCommands(itemId, selectedId));
    return commands;
  }

  function textEntry(): MobileTextEntry | null {
    if (deps.state.mode !== 'whiteboardEdit') return null;
    return { label: 'Whiteboard message', value: deps.state.nicknameInput, maxLength: maxMessageLength(), inputMode: 'text', submitLabel: editingEntry ? 'Replace message' : 'Add message' };
  }

  return { open, result, reset, reconcile, handleInput, commands, textEntry };
}
