import { createWhiteboardController } from '../../whiteboardController';
import type { ItemBehavior, ItemBehaviorDeps } from '../runtimeShared';

/** Connect the board reader and writer through the shared item runtime hooks. */
export function createWhiteboardBehavior(deps: ItemBehaviorDeps): ItemBehavior {
  const controller = createWhiteboardController({
    state: deps.state,
    send: deps.signalingSend,
    confirm: deps.confirm,
    closeConfirmation: deps.closeConfirmation,
    status: deps.updateStatus,
    blip: () => deps.audio.sfxUiBlip(),
    cancel: () => deps.audio.sfxUiCancel(),
    applyTextInputEdit: deps.applyTextInputEdit,
    setReplaceTextOnNextType: deps.setReplaceTextOnNextType,
  });
  const ownsMenu = (mode: string) => mode === 'whiteboardRead' || mode === 'whiteboardActions';
  return {
    onCleanup: controller.reset,
    onWorldUpdate: controller.reconcile,
    onActionResultStatus: (message) => {
      if (!message.ok || !message.itemId || (message.action !== 'use' && message.action !== 'secondary_use')) return false;
      if (deps.state.items.get(message.itemId)?.type !== 'whiteboard') return false;
      controller.open(message.itemId, message.action === 'use' ? 'read' : 'add');
      return true;
    },
    onIncomingMessage: (message) => {
      if (message.type !== 'whiteboard_result') return false;
      controller.result(message);
      return true;
    },
    handleModeInput: controller.handleInput,
    canOpenModeCommandPalette: ownsMenu,
    getModeCommands: (mode) => ownsMenu(mode) ? controller.commands() : [],
    getTextEntry: controller.textEntry,
  };
}
