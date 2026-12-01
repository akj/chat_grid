import { createInteractionController } from '../interactionController';
import type { ItemBehavior, ItemBehaviorDeps } from './runtimeShared';
/** Connect ordinary server-authored interactions through the shared item runtime hooks. */
export function createInteractionBehavior(deps: ItemBehaviorDeps): ItemBehavior {
  const controller = createInteractionController({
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
  const ownsMenu = (mode: string) => mode === 'itemInteraction';
  return {
    onCleanup: controller.reset,
    onWorldUpdate: controller.reconcile,
    onIncomingMessage: (message) => {
      if (message.type === 'item_session_closed') {
        if (message.kind !== 'interaction') return false;
        controller.closed(message);
        return true;
      }
      if (message.type !== 'item_interaction_result')
        return false;
      controller.result(message);
      return true;
    },
    handleModeInput: controller.handleInput,
    canOpenModeCommandPalette: ownsMenu,
    getModeCommands: (mode) => ownsMenu(mode) ? controller.commands() : [],
    getTextEntry: controller.textEntry,
  };
}
