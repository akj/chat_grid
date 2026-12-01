import type { ConfirmationRequest } from '../input/confirmationController';
import type { CommandDescriptor, ModeInput } from '../input/commandTypes';
import { getEditSessionAction } from '../input/editSession';
import { handleMenuRowKey } from '../input/listController';
import type { MobileTextEntry } from '../input/mobileController';
import type { IncomingMessage, OutgoingMessage, ItemInteractionView, ItemInteractionAction } from '../network/protocol';
import { type GameState } from '../state/gameState';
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
/** Present server-authored ordinary interactions without item-specific modes or rules. */
export function createInteractionController(deps: Deps) {
  let itemId: string | null = null;
  let sessionId: string | null = null;
  let view: ItemInteractionView | null = null;
  let index = 0;
  let sequence = 0;
  let version: number | undefined;
  let pending: {
    requestId: string;
    text?: string;
  } | null = null;
  let confirmation: ConfirmationRequest | null = null;
  const selections = new Map<string, string>();
  function reset(notify = true): void {
    if (notify && itemId && sessionId) deps.send({ type: 'item_session_exit', itemId, sessionId });
    sessionId = null;
    if (confirmation)
      deps.closeConfirmation(confirmation);
    confirmation = null;
    itemId = null;
    view = null;
    pending = null;
    version = undefined;
    selections.clear();
  }
  function close(notify = true): void {
    const ownedMode = deps.state.mode === 'itemInteraction' || deps.state.mode === 'itemInteractionText';
    reset(notify);
    if (ownedMode) {
      deps.state.mode = 'normal';
      deps.state.nicknameInput = '';
      deps.state.cursorPos = 0;
    }
  }
  function closed(message: Extract<IncomingMessage, { type: 'item_session_closed' }>): boolean {
    if (message.kind !== 'interaction' || message.itemId !== itemId || message.sessionId !== sessionId) return false;
    close(false);
    if (message.reason) deps.status(message.reason);
    return true;
  }
  function send(action: ItemInteractionAction, value?: string): void {
    if (!itemId || pending)
      return;
    const requestId = `interaction-${++sequence}`;
    pending = { requestId, text: value };
    deps.send({ type: 'item_interaction', itemId, requestId, action, value, ...(sessionId ? { sessionId } : {}) });
  }
  function back(): void {
    if (view?.back)
      send(view.back);
    else
      close();
  }
  function present(next: ItemInteractionView): void {
    const selected = view?.rows[index]?.id;
    if (view && selected) selections.set(view.id, selected);
    view = next;
    index = Math.max(0, next.rows.findIndex(row => row.id === selections.get(next.id)));
    if (next.kind === 'text') {
      deps.state.mode = 'itemInteractionText';
      deps.state.nicknameInput = next.value;
      deps.state.cursorPos = next.value.length;
      deps.setReplaceTextOnNextType(false);
      deps.status(`${next.message || next.title}. Up to ${next.maxLength} characters. Enter to save, Escape to cancel.`);
    }
    else if (next.kind === 'confirm') {
      confirmation = {
        prompt: next.message || next.title, onConfirm: () => {
          confirmation = null; if (next.submit)
            send(next.submit);
        }, onCancel: () => { confirmation = null; back(); }
      };
      deps.confirm(confirmation);
    }
    else {
      deps.state.mode = 'itemInteraction';
      deps.status(next.rows[index]?.label ?? next.message ?? next.title);
    }
  }
  function result(message: Extract<IncomingMessage, {
    type: 'item_interaction_result';
  }>): void {
    if (message.requestId && (message.itemId !== itemId || message.requestId !== pending?.requestId))
      return;
    const submitted = pending;
    pending = null;
    if (message.close) {
      close(false);
      deps.status(message.message);
      return;
    }
    if (!message.ok) {
      if (view?.kind === 'confirm' && deps.state.mode === 'confirmYesNo')
        present(view);
      deps.status(message.message);
      deps.cancel();
      return;
    }
    if (submitted?.text !== undefined && deps.state.nicknameInput !== submitted.text) {
      deps.status(message.message);
      return;
    }
    const mayPresent = itemId === null || deps.state.mode === 'itemInteraction' || deps.state.mode === 'itemInteractionText' || (view?.kind === 'confirm' && deps.state.mode === 'confirmYesNo');
    itemId = message.itemId;
    sessionId = message.sessionId ?? null;
    version = deps.state.items.get(itemId)?.version;
    if (message.view) {
      if (mayPresent) present(message.view);
      else view = message.view;
    }
    if (message.message)
      deps.status(message.message);
  }
  function reconcile(): void {
    if (!itemId)
      return;
    const item = deps.state.items.get(itemId);
    // Refresh only read-only lists. Text and confirmation retain their original
    // opaque conflict context, even if another visitor changes the item.
    if (deps.state.mode === 'itemInteraction' && item && view?.kind === 'list' && view.refresh && !pending && item.version !== version) {
      version = item.version;
      send(view.refresh);
    }
  }
  function commands(): Array<CommandDescriptor & {
    run: () => void;
  }> {
    if (!view || view.kind !== 'list')
      return [];
    return view.commands.map(row => ({ id: row.id, label: row.label, tooltip: row.tooltip, shortcut: row.shortcut, section: view!.title, run: () => send(row.action) }));
  }
  function handleInput(mode: string, input: ModeInput): boolean {
    if (mode === 'itemInteractionText' && view?.kind === 'text') {
      const action = getEditSessionAction(input.code);
      if (action === 'cancel') {
        if (!pending) {
          back();
          deps.cancel();
        }
      }
      else if (action === 'submit') {
        if (view.submit)
          send(view.submit, deps.state.nicknameInput);
      }
      else if (!pending)
        deps.applyTextInputEdit(input.code, input.key, view.maxLength, input.ctrlKey);
      return true;
    }
    if (mode !== 'itemInteraction' || !view)
      return false;
    if (input.code === 'Enter' && input.shiftKey) {
      const row = view.commands.find(row => row.shortcut === 'Shift+Enter');
      if (row)
        send(row.action);
      return true;
    }
    const control = handleMenuRowKey(input.code, input.key, view.rows, index, { label: row => row.label, tooltip: row => row.tooltip, updateStatus: deps.status, blip: deps.blip });
    if (control.type === 'move')
      index = control.index;
    else if (control.type === 'select' && view.rows[index])
      send(view.rows[index].action);
    else if (control.type === 'cancel' && !pending) {
      back();
      deps.cancel();
    }
    return true;
  }
  function textEntry(): MobileTextEntry | null {
    return deps.state.mode === 'itemInteractionText' && view?.kind === 'text' ? { label: view.title, value: deps.state.nicknameInput, maxLength: view.maxLength, inputMode: 'text', submitLabel: view.submitLabel } : null;
  }
  return { reset, result, closed, reconcile, commands, handleInput, textEntry };
}
