import { handleListControlKey, handleMenuRowKey } from '../input/listController';
import type { ConfirmationRequest } from '../input/confirmationController';
import type { IncomingMessage, OutgoingMessage } from '../network/protocol';
import type { GameMode, SelectionContext, WorldItem } from '../state/gameState';
import type { ItemAction } from './itemActionRequests';

type ItemManagementAction = 'delete' | 'transfer' | 'hand' | 'duplicate';
type ItemManagementTargetAction = 'transfer' | 'hand';

export type ItemManagementOption = {
  action: ItemManagementAction;
  label: string;
  tooltip?: string;
};

type ItemManagementConfirmContext = {
  itemId: string;
  action: 'delete' | 'transfer';
  prompt: string;
  targetUserId?: string;
};

export type ItemTransferTarget = {
  userId: string;
  username: string;
  online: boolean;
};

type ItemTargetResponse =
  | Extract<IncomingMessage, { type: 'item_transfer_targets' }>
  | Extract<IncomingMessage, { type: 'item_hand_targets' }>;

type ItemControllerDeps = {
  onBeginProperties?: () => void;
  state: {
    mode: GameMode;
    selectionContext: SelectionContext;
    selectedItemIds: string[];
    selectedItemIndex: number;
    selectedItemId: string | null;
    itemPropertyKeys: string[];
    itemPropertyIndex: number;
    editingPropertyKey: string | null;
    items: Map<string, WorldItem>;
    peers: Map<string, unknown>;
    player: { id: string | null };
    elevatorItemId: string | null;
  };
  signalingSend: (message: OutgoingMessage) => void;
  announceMenuEntry: (title: string, firstOption: string) => void;
  updateStatus: (message: string) => void;
  sfxUiBlip: () => void;
  sfxUiCancel: () => void;
  getActions: (itemId: string) => ItemAction[];
  requestActions: (itemId: string, apply: () => void) => void;
  itemLabel: (item: WorldItem) => string;
  getEditableItemPropertyKeys: (item: WorldItem) => string[];
  getInspectItemPropertyKeys: (item: WorldItem) => string[];
  getItemPropertyValue: (item: WorldItem, key: string) => string;
  itemPropertyLabel: (key: string) => string;
  useItem: (item: WorldItem) => void;
  secondaryUseItem: (item: WorldItem) => void;
  pickupDropItem: (item: WorldItem) => void;
  openConfirmation: (request: ConfirmationRequest) => void;
};

/**
 * Creates the shared item selection/management/property flow controller.
 */
export function createItemInteractionController(deps: ItemControllerDeps): {
  reset: () => void;
  beginItemSelection: (context: Exclude<SelectionContext, null>, items: WorldItem[]) => void;
  beginItemManagement: (item: WorldItem) => void;
  beginItemProperties: (item: WorldItem, showAll?: boolean) => void;
  recomputeActiveItemPropertyKeys: (itemId: string) => void;
  reconcileAccess: () => void;
  getManagementOptions: (item: WorldItem) => ItemManagementOption[];
  runManagementAction: (itemId: string, action: ItemManagementAction) => void;
  handleItemTransferTargets: (message: Extract<IncomingMessage, { type: 'item_transfer_targets' }>) => void;
  handleItemHandTargets: (message: Extract<IncomingMessage, { type: 'item_hand_targets' }>) => void;
  handleSelectItemModeInput: (code: string, key: string) => void;
  handleItemManageOptionsModeInput: (code: string, key: string) => void;
  handleItemManageTransferUserModeInput: (code: string, key: string) => void;
} {
  let itemManagementSelectedItemId: string | null = null;
  let itemManagementOptions: ItemManagementOption[] = [];
  let itemManagementOptionIndex = 0;
  let itemManagementTargetUserIndex = 0;
  let itemManagementTransferTargets: ItemTransferTarget[] = [];
  let itemManagementTargetAction: ItemManagementTargetAction | null = null;
  let itemManagementReturnMode: GameMode | null = null;
  let itemPropertiesShowAll = false;

  function getManagementOptions(item: WorldItem): ItemManagementOption[] {
    return deps.getActions(item.id)
      .filter((action): action is ItemAction & { id: ItemManagementAction } =>
        ['delete', 'transfer', 'hand', 'duplicate'].includes(action.id))
      .map(({ id, label, tooltip }) => ({ action: id, label, tooltip }));
  }

  function transferTargetLabel(target: ItemTransferTarget): string {
    return target.online ? `${target.username}, online` : `${target.username}, offline`;
  }

  function resetItemManagementState(): void {
    itemManagementSelectedItemId = null;
    itemManagementOptions = [];
    itemManagementOptionIndex = 0;
    itemManagementReturnMode = null;
    resetItemManagementTargetSelection();
  }

  function resetItemManagementTargetSelection(): void {
    itemManagementTransferTargets = [];
    itemManagementTargetUserIndex = 0;
    itemManagementTargetAction = null;
  }

  function getManagementActionItem(itemId: string, action: ItemManagementAction): WorldItem | undefined {
    const item = deps.state.items.get(itemId);
    if (item && getManagementOptions(item).some((option) => option.action === action)) return item;
    deps.updateStatus(item ? 'This item action is no longer available.' : 'Item no longer exists.');
    deps.sfxUiCancel();
    return undefined;
  }

  function closeItemManagement(returnMode: GameMode = 'normal'): void {
    deps.state.mode = returnMode;
    resetItemManagementState();
  }

  function returnFromManagementAction(message?: string): void {
    if (itemManagementReturnMode !== null) {
      closeItemManagement(itemManagementReturnMode);
    } else {
      resetItemManagementTargetSelection();
      deps.state.mode = 'itemManageOptions';
    }
    deps.updateStatus(message ?? itemManagementOptions[itemManagementOptionIndex]?.label ?? 'Cancelled.');
  }

  function openItemManagementConfirm(context: ItemManagementConfirmContext): void {
    deps.openConfirmation({
      prompt: context.prompt,
      onConfirm: () => {
        const item = getManagementActionItem(context.itemId, context.action);
        closeItemManagement(item ? 'normal' : itemManagementReturnMode ?? 'normal');
        if (!item) return;
        if (context.action === 'delete') {
          deps.signalingSend({ type: 'item_delete', itemId: context.itemId });
        } else if (context.targetUserId) {
          deps.signalingSend({
            type: 'item_transfer',
            itemId: context.itemId,
            targetUserId: context.targetUserId,
          });
        }
      },
      onCancel: () => returnFromManagementAction(),
    });
  }

  function selectionItemLabel(item: WorldItem, context: Exclude<SelectionContext, null>): string {
    const baseLabel = deps.itemLabel(item);
    const carriedByPlayer = deps.state.player.id !== null && item.carrierId === deps.state.player.id;
    const label = carriedByPlayer ? `${baseLabel}, held` : baseLabel;
    if (context === 'pickupDrop') {
      return `${carriedByPlayer ? 'Drop' : 'Pick up'} ${label}`;
    }
    return label;
  }

  function beginItemSelection(context: Exclude<SelectionContext, null>, items: WorldItem[]): void {
    if (items.length === 0) {
      deps.updateStatus('No items available.');
      deps.sfxUiCancel();
      return;
    }
    deps.state.mode = 'selectItem';
    deps.state.selectionContext = context;
    deps.state.selectedItemIds = items.map((item) => item.id);
    deps.state.selectedItemIndex = 0;
    deps.announceMenuEntry('Select item', selectionItemLabel(items[0], context));
  }

  function beginItemManagement(item: WorldItem): void {
    deps.requestActions(item.id, () => openItemManagement(item));
  }

  function openItemManagement(item: WorldItem): void {
    const options = getManagementOptions(item);
    if (options.length === 0) {
      deps.updateStatus('No item management actions available.');
      deps.sfxUiCancel();
      return;
    }
    resetItemManagementState();
    itemManagementSelectedItemId = item.id;
    itemManagementOptions = options;
    deps.state.mode = 'itemManageOptions';
    deps.announceMenuEntry('Items', itemManagementOptions[0].label);
  }

  function startManagementAction(item: WorldItem, action: ItemManagementAction): void {
    resetItemManagementTargetSelection();
    if (action === 'duplicate') {
      closeItemManagement();
      deps.signalingSend({ type: 'item_duplicate', itemId: item.id });
      return;
    }
    if (action === 'delete') {
      openItemManagementConfirm({ itemId: item.id, action, prompt: `Delete ${deps.itemLabel(item)}?` });
      return;
    }
    itemManagementTargetAction = action;
    deps.state.mode = 'itemManageOptions';
    deps.signalingSend(action === 'hand'
      ? { type: 'item_hand_targets', itemId: item.id }
      : { type: 'item_transfer_targets', itemId: item.id });
    deps.updateStatus('Loading users...');
    deps.sfxUiBlip();
  }

  function runManagementAction(itemId: string, action: ItemManagementAction): void {
    deps.requestActions(itemId, () => runCurrentManagementAction(itemId, action));
  }

  function runCurrentManagementAction(itemId: string, action: ItemManagementAction): void {
    const item = getManagementActionItem(itemId, action);
    if (!item) return;
    resetItemManagementState();
    itemManagementReturnMode = deps.state.mode;
    itemManagementSelectedItemId = item.id;
    startManagementAction(item, action);
  }

  function beginItemProperties(item: WorldItem, showAll = false): void {
    if (showAll) { openItemProperties(item, true); return; }
    deps.requestActions(item.id, () => {
      if (!deps.getActions(item.id).some((action) => action.id === 'edit')) {
        deps.updateStatus('This item action is no longer available.');
        deps.sfxUiCancel();
        return;
      }
      openItemProperties(item, false);
    });
  }

  function openItemProperties(item: WorldItem, showAll: boolean): void {
    itemPropertiesShowAll = showAll;
    deps.state.selectedItemId = item.id;
    deps.state.mode = 'itemProperties';
    deps.state.editingPropertyKey = null;
    deps.state.itemPropertyKeys = showAll ? deps.getInspectItemPropertyKeys(item) : deps.getEditableItemPropertyKeys(item);
    deps.state.itemPropertyIndex = 0;
    if (deps.state.itemPropertyKeys.length === 0) {
      deps.updateStatus('No properties available.');
      deps.sfxUiCancel();
      deps.state.mode = 'normal';
      deps.state.selectedItemId = null;
      return;
    }
    deps.onBeginProperties?.();
    const key = deps.state.itemPropertyKeys[0];
    const value = deps.getItemPropertyValue(item, key);
    deps.updateStatus(`${deps.itemPropertyLabel(key)}: ${value}`);
    deps.sfxUiBlip();
  }

  function recomputeActiveItemPropertyKeys(itemId: string): void {
    if (deps.state.mode !== 'itemProperties' || deps.state.selectedItemId !== itemId) {
      return;
    }
    const item = deps.state.items.get(itemId);
    if (!item) {
      return;
    }
    const previousKey = deps.state.itemPropertyKeys[deps.state.itemPropertyIndex] ?? null;
    const nextKeys = itemPropertiesShowAll ? deps.getInspectItemPropertyKeys(item) : deps.getEditableItemPropertyKeys(item);
    deps.state.itemPropertyKeys = nextKeys;
    if (nextKeys.length === 0) {
      deps.state.itemPropertyIndex = 0;
      return;
    }
    if (previousKey && nextKeys.includes(previousKey)) {
      deps.state.itemPropertyIndex = nextKeys.indexOf(previousKey);
      return;
    }
    deps.state.itemPropertyIndex = Math.max(0, Math.min(deps.state.itemPropertyIndex, nextKeys.length - 1));
  }

  function reconcileAccess(): void {
    const itemId = deps.state.selectedItemId;
    if (!itemId || !['itemProperties', 'itemPropertyEdit', 'optionSelect'].includes(deps.state.mode)) return;
    const action = itemPropertiesShowAll ? 'inspect' : 'edit';
    deps.requestActions(itemId, () => {
      if (deps.state.selectedItemId !== itemId || deps.getActions(itemId).some(row => row.id === action)) return;
      deps.onBeginProperties?.();
      deps.state.selectedItemId = null;
      deps.state.editingPropertyKey = null;
      deps.state.itemPropertyKeys = [];
      deps.state.mode = 'normal';
      deps.updateStatus('This item action is no longer available.');
      deps.sfxUiCancel();
    });
  }

  function handleItemTargets(action: ItemManagementTargetAction, message: ItemTargetResponse): void {
    if (
      deps.state.mode !== 'itemManageOptions' ||
      itemManagementSelectedItemId !== message.itemId ||
      itemManagementTargetAction !== action
    ) {
      return;
    }
    if (!getManagementActionItem(message.itemId, action)) {
      closeItemManagement(itemManagementReturnMode ?? 'normal');
      return;
    }
    itemManagementTransferTargets = [...message.targets];
    if (itemManagementTransferTargets.length === 0) {
      returnFromManagementAction(action === 'hand' ? 'No nearby users available to hand item to.' : 'No users available to transfer ownership to.');
      deps.sfxUiCancel();
      return;
    }
    itemManagementTargetUserIndex = 0;
    deps.state.mode = 'itemManageTransferUser';
    deps.announceMenuEntry('Users', transferTargetLabel(itemManagementTransferTargets[0]));
  }

  function handleItemTransferTargets(message: Extract<IncomingMessage, { type: 'item_transfer_targets' }>): void {
    handleItemTargets('transfer', message);
  }

  function handleItemHandTargets(message: Extract<IncomingMessage, { type: 'item_hand_targets' }>): void {
    handleItemTargets('hand', message);
  }

  function handleSelectItemModeInput(code: string, key: string): void {
    if (deps.state.selectedItemIds.length === 0) {
      deps.state.mode = 'normal';
      deps.state.selectionContext = null;
      return;
    }
    const control = handleListControlKey(code, key, deps.state.selectedItemIds, deps.state.selectedItemIndex, (itemId) => {
      const item = deps.state.items.get(itemId);
      return item ? deps.itemLabel(item) : '';
    });
    if (control.type === 'move') {
      deps.state.selectedItemIndex = control.index;
      const current = deps.state.items.get(deps.state.selectedItemIds[deps.state.selectedItemIndex]);
      const context = deps.state.selectionContext;
      if (current && context) {
        deps.updateStatus(selectionItemLabel(current, context));
        deps.sfxUiBlip();
      }
      return;
    }
    if (control.type === 'select') {
      const selected = deps.state.items.get(deps.state.selectedItemIds[deps.state.selectedItemIndex]);
      if (!selected) {
        deps.state.mode = 'normal';
        deps.state.selectionContext = null;
        return;
      }
      const context = deps.state.selectionContext;
      deps.state.mode = 'normal';
      deps.state.selectionContext = null;
      if (context === 'pickupDrop') {
        deps.pickupDropItem(selected);
        return;
      }
      if (context === 'delete') {
        deps.signalingSend({ type: 'item_delete', itemId: selected.id });
        return;
      }
      if (context === 'edit') {
        beginItemProperties(selected);
        return;
      }
      if (context === 'use') {
        deps.useItem(selected);
        return;
      }
      if (context === 'secondaryUse') {
        deps.secondaryUseItem(selected);
        return;
      }
      if (context === 'inspect') {
        beginItemProperties(selected, true);
        return;
      }
      if (context === 'manage') {
        beginItemManagement(selected);
      }
      return;
    }
    if (control.type === 'cancel') {
      deps.state.mode = 'normal';
      deps.state.selectionContext = null;
      deps.updateStatus('Cancelled.');
      deps.sfxUiCancel();
    }
  }

  function handleItemManageOptionsModeInput(code: string, key: string): void {
    if (itemManagementReturnMode !== null) {
      if (code === 'Escape') {
        returnFromManagementAction();
        deps.sfxUiCancel();
      }
      return;
    }
    if (!itemManagementSelectedItemId) {
      deps.state.mode = 'normal';
      resetItemManagementState();
      return;
    }
    const item = deps.state.items.get(itemManagementSelectedItemId);
    if (!item) {
      deps.state.mode = 'normal';
      resetItemManagementState();
      deps.updateStatus('Item no longer exists.');
      deps.sfxUiCancel();
      return;
    }
    const previousAction = itemManagementOptions[itemManagementOptionIndex]?.action;
    itemManagementOptions = getManagementOptions(item);
    if (itemManagementOptions.length === 0) {
      deps.state.mode = 'normal';
      resetItemManagementState();
      deps.updateStatus('No item management actions available.');
      deps.sfxUiCancel();
      return;
    }
    const nextIndex = itemManagementOptions.findIndex((option) => option.action === previousAction);
    itemManagementOptionIndex = Math.max(0, nextIndex);
    if (code === 'Enter' && nextIndex === -1) {
      deps.updateStatus(`This item action is no longer available. ${itemManagementOptions[itemManagementOptionIndex].label}.`);
      deps.sfxUiCancel();
      return;
    }
    const control = handleMenuRowKey(code, key, itemManagementOptions, itemManagementOptionIndex, {
      label: (entry) => entry.label,
      tooltip: (entry) => entry.tooltip,
      updateStatus: deps.updateStatus,
      blip: deps.sfxUiBlip,
      helpBlip: deps.sfxUiBlip,
    });
    if (control.type === 'move') {
      itemManagementOptionIndex = control.index;
      return;
    }
    if (code === 'Space') return;
    if (control.type === 'select') {
      const action = itemManagementOptions[itemManagementOptionIndex].action;
      deps.requestActions(item.id, () => {
        const current = getManagementActionItem(item.id, action);
        if (current) startManagementAction(current, action);
      });
      return;
    }
    if (control.type === 'cancel') {
      deps.state.mode = 'normal';
      resetItemManagementState();
      deps.updateStatus('Cancelled.');
      deps.sfxUiCancel();
    }
  }

  function handleItemManageTransferUserModeInput(code: string, key: string): void {
    if (
      deps.state.mode !== 'itemManageTransferUser' ||
      !itemManagementSelectedItemId ||
      !itemManagementTargetAction ||
      itemManagementTransferTargets.length === 0
    ) {
      returnFromManagementAction();
      return;
    }
    const control = handleListControlKey(
      code,
      key,
      itemManagementTransferTargets,
      itemManagementTargetUserIndex,
      (target) => transferTargetLabel(target),
    );
    if (control.type === 'move') {
      itemManagementTargetUserIndex = control.index;
      const label = transferTargetLabel(itemManagementTransferTargets[itemManagementTargetUserIndex]);
      deps.updateStatus(label);
      deps.sfxUiBlip();
      return;
    }
    if (control.type === 'select') {
      const item = getManagementActionItem(itemManagementSelectedItemId, itemManagementTargetAction);
      const target = itemManagementTransferTargets[itemManagementTargetUserIndex];
      if (!item || !target) {
        closeItemManagement(itemManagementReturnMode ?? 'normal');
        return;
      }
      const targetAction = itemManagementTargetAction;
      if (targetAction === 'hand') {
        deps.state.mode = 'normal';
        deps.signalingSend({
          type: 'item_hand',
          itemId: item.id,
          targetUserId: target.userId,
        });
        resetItemManagementState();
        return;
      }
      resetItemManagementTargetSelection();
      openItemManagementConfirm({
        itemId: item.id,
        action: 'transfer',
        prompt: `Transfer ${deps.itemLabel(item)} to ${target.username}?`,
        targetUserId: target.userId,
      });
      return;
    }
    if (control.type === 'cancel') {
      returnFromManagementAction();
      deps.sfxUiCancel();
    }
  }

  return {
    reset: resetItemManagementState,
    beginItemSelection,
    beginItemManagement,
    beginItemProperties,
    recomputeActiveItemPropertyKeys,
    reconcileAccess,
    getManagementOptions,
    runManagementAction,
    handleItemTransferTargets,
    handleItemHandTargets,
    handleSelectItemModeInput,
    handleItemManageOptionsModeInput,
    handleItemManageTransferUserModeInput,
  };
}
