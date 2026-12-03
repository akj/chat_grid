import { type WorldItem } from '../state/gameState';
import {
  getEditableItemPropertyKeys,
  getItemPropertyMetadata,
  getItemPropertyOptionValues,
  itemPropertyLabel,
} from './itemRegistry';
import { describePropertyHelp, validateNumericPropertyInput } from '../input/propertyControls';

/** Builds shared item-property presentation/validation helpers used by item menus and message echoes. */
export function createItemPropertyPresentation(): {
  getItemPropertyValue: (item: WorldItem, key: string) => string;
  isItemPropertyEditable: (item: WorldItem, key: string) => boolean;
  describeItemPropertyHelp: (item: WorldItem, key: string) => string;
  validateNumericItemPropertyInput: (
    item: WorldItem,
    key: string,
    rawValue: string,
    requireInteger: boolean,
  ) => { ok: true; value: number } | { ok: false; message: string };
} {
  const getItemPropertyValue = (item: WorldItem, key: string): string => {
    const projected = item.editorFields?.find(row => row.id === key)?.displayValue
      ?? item.inspectFields?.find(row => row.id === key)?.displayValue;
    return projected ?? item.display?.[key] ?? '';
  };

  const isItemPropertyEditable = (item: WorldItem, key: string): boolean => getEditableItemPropertyKeys(item).includes(key);

  const describeItemPropertyHelp = (item: WorldItem, key: string): string => {
    const metadata = getItemPropertyMetadata(item.type, key);
    return describePropertyHelp(
      itemPropertyLabel(key),
      { ...metadata, options: getItemPropertyOptionValues(item.type, key) },
      isItemPropertyEditable(item, key),
    );
  };

  const validateNumericItemPropertyInput = (
    item: WorldItem,
    key: string,
    rawValue: string,
    requireInteger: boolean,
  ): { ok: true; value: number } | { ok: false; message: string } => {
    return validateNumericPropertyInput(
      itemPropertyLabel(key),
      rawValue,
      getItemPropertyMetadata(item.type, key),
      requireInteger,
    );
  };

  return {
    getItemPropertyValue,
    isItemPropertyEditable,
    describeItemPropertyHelp,
    validateNumericItemPropertyInput,
  };
}
