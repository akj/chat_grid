import type { RelativePropertyOperation } from '../network/protocol';
import { formatSteppedNumber, snapNumberToStep } from './numeric';

export type PropertyOption = { id: string; label: string; tooltip?: string };

export type PropertyControlMetadata = {
  valueType?: string;
  tooltip?: string;
  maxLength?: number;
  minLength?: number;
  options?: readonly (string | PropertyOption)[];
  range?: { min: number; max: number; step?: number; anchor?: number };
};
const KEY_OPERATIONS: Record<string, RelativePropertyOperation> = {
  ArrowLeft: 'previous', ArrowRight: 'next', PageUp: 'pageUp', PageDown: 'pageDown',
};

export type PropertyAdjustment = {
  value: string | number | boolean;
  displayValue: string;
  hitBoundary: boolean;
};

/** Validate text lengths supplied by the grid before submitting an editor value. */
export function validateTextPropertyInput(label: string, value: string, metadata: PropertyControlMetadata) {
  const minimum = metadata.minLength ?? 0;
  const maximum = metadata.maxLength ?? Infinity;
  if (value.trim().length < minimum || value.length > maximum) {
    return { ok: false as const, message: `${label} must contain ${minimum} to ${maximum} characters.` };
  }
  return { ok: true as const, value };
}

/** Normalize property option metadata for selectors and direct cycling. */
export function getPropertyOptions(metadata: PropertyControlMetadata | undefined): PropertyOption[] {
  return (metadata?.options ?? []).map((option) => (
    typeof option === 'string' ? { id: option, label: option } : option
  ));
}

export function formatPropertyValue(value: string | number | boolean, metadata?: PropertyControlMetadata): string {
  const option = getPropertyOptions(metadata).find((entry) => entry.id === String(value));
  if (option) return option.label;
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  const step = metadata?.range?.step;
  if (typeof value === 'number' && step && step > 0) return formatSteppedNumber(value, step);
  return String(value);
}

/** Include the property name when navigating to its row. */
export function formatPropertyRow(name: string, value: string | number, separator = ': '): string {
  return `${name}${separator}${value}`;
}

/** While a setting is selected, speak only its new value. Navigation supplies the property name. */
export function announcePropertyValue(
  updateStatus: (message: string) => void,
  value: string | number | boolean,
  metadata?: PropertyControlMetadata,
): void {
  updateStatus(formatPropertyValue(value, metadata));
}

/** Step a numeric text editor using the same formatting, cursor, and feedback contract. */
export function applyNumericPropertyKey(
  code: string,
  state: { nicknameInput: string; cursorPos: number },
  metadata: PropertyControlMetadata | undefined,
  feedback: {
    setReplaceTextOnNextType: (replace: boolean) => void;
    updateStatus: (message: string) => void;
    cue: (success: boolean) => void;
  },
  fallback: unknown = 0,
): PropertyAdjustment | null {
  const parsed = Number(state.nicknameInput.trim());
  const adjustment = adjustPropertyValue(
    code, Number.isFinite(parsed) ? parsed : fallback, metadata, 'vertical',
  );
  if (!adjustment) return null;
  state.nicknameInput = adjustment.displayValue;
  state.cursorPos = adjustment.displayValue.length;
  feedback.setReplaceTextOnNextType(false);
  announcePropertyValue(feedback.updateStatus, adjustment.value, metadata);
  feedback.cue(!adjustment.hitBoundary);
  return adjustment;
}

/** Whether the grid projected a calculated value that no key or editor may change. */
export function isReadonlyProperty(metadata: PropertyControlMetadata | undefined): boolean {
  return metadata?.valueType === 'readonly';
}

/** Describe a property using shared type, range, option, and editability metadata. */
export function describePropertyHelp(
  label: string,
  metadata: PropertyControlMetadata | undefined,
  editable: boolean,
): string {
  if (isReadonlyProperty(metadata)) return `${metadata?.tooltip ?? `${label}.`} Read only.`;
  const parts = [metadata?.tooltip ?? `${label}.`];
  if (metadata?.valueType) parts.push(`Type: ${metadata.valueType}.`);
  if (metadata?.range) {
    const stepText = metadata.range.step !== undefined ? ` step ${metadata.range.step}` : '';
    parts.push(`Range: ${metadata.range.min} to ${metadata.range.max}${stepText}.`);
  } else {
    const options = getPropertyOptions(metadata);
    if (options.length > 0) parts.push(`Options: ${options.map((option) => option.label).join(', ')}.`);
  }
  if (metadata?.maxLength !== undefined) {
    parts.push(`Max length: ${metadata.maxLength} characters.`);
  }
  parts.push(editable ? 'Editable.' : 'Read only.');
  return parts.join(' ');
}

/** Apply standard arrow/page-key behavior to a list, boolean, or numeric property. */
export function adjustPropertyValue(
  code: string,
  currentValue: unknown,
  metadata: PropertyControlMetadata | undefined,
  axis: 'horizontal' | 'vertical' = 'horizontal',
): PropertyAdjustment | null {
  const options = getPropertyOptions(metadata);
  if (options.length > 0 && axis === 'horizontal') {
    if (!['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(code)) return null;
    const normalized = String(currentValue ?? '').trim().toLowerCase();
    const currentIndex = Math.max(0, options.findIndex((option) => option.id.toLowerCase() === normalized));
    const pageJump = Math.min(10, Math.max(1, options.length - 1));
    const delta = code === 'ArrowRight' ? 1 : code === 'ArrowLeft' ? -1 : code === 'PageDown' ? pageJump : -pageJump;
    const option = options[(currentIndex + delta + options.length) % options.length];
    return { value: option.id, displayValue: option.label, hitBoundary: false };
  }

  if (metadata?.valueType === 'boolean' && axis === 'horizontal') {
    if (!['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(code)) return null;
    const current = typeof currentValue === 'boolean'
      ? currentValue
      : ['on', 'true', '1', 'yes'].includes(String(currentValue).trim().toLowerCase());
    const value = !current;
    return { value, displayValue: formatPropertyValue(value), hitBoundary: false };
  }

  if (metadata?.valueType !== 'number') return null;
  const decreaseKey = axis === 'horizontal' ? 'ArrowLeft' : 'ArrowDown';
  const increaseKey = axis === 'horizontal' ? 'ArrowRight' : 'ArrowUp';
  if (![decreaseKey, increaseKey, 'PageUp', 'PageDown'].includes(code)) return null;
  const range = metadata.range;
  const step = range?.step && range.step > 0 ? range.step : 1;
  const parsed = Number(currentValue);
  const current = Number.isFinite(parsed) ? parsed : range?.min ?? 0;
  const multiplier = code === 'PageUp' || code === 'PageDown' ? 10 : 1;
  const direction = code === increaseKey || code === 'PageUp' ? 1 : -1;
  const anchor = range?.anchor ?? range?.min ?? 0;
  const attempted = snapNumberToStep(current + direction * step * multiplier, step, anchor);
  const value = Math.max(range?.min ?? -Infinity, Math.min(range?.max ?? Infinity, attempted));
  return {
    value,
    displayValue: formatSteppedNumber(value, step),
    hitBoundary: Math.abs(value - current) < 1e-9 || Math.abs(value - attempted) > 1e-9,
  };
}

/** Map a supported property key to a relative server operation without predicting its value. */
export function propertyOperation(
  code: string,
  metadata: PropertyControlMetadata | undefined,
  axis: 'horizontal' | 'vertical' = 'horizontal',
): RelativePropertyOperation | null {
  if (axis !== 'horizontal' || !['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(code)) return null;
  if (!getPropertyOptions(metadata).length && metadata?.valueType !== 'number' && metadata?.valueType !== 'boolean') return null;
  return KEY_OPERATIONS[code] ?? null;
}

/** Encode a typed number without changing the value submitted to the grid. */
export function parsePropertyNumber(label: string, raw: string): { ok: true; value: number } | { ok: false; message: string } {
  const value = Number(raw);
  return raw.trim() && Number.isFinite(value) ? { ok: true, value } : { ok: false, message: `${label} must be a number.` };
}

/** Parse, range-check, and step-normalize numeric property input. */
export function validateNumericPropertyInput(
  label: string,
  rawValue: string,
  metadata: PropertyControlMetadata | undefined,
  requireInteger: boolean,
): { ok: true; value: number } | { ok: false; message: string } {
  const result = parsePropertyNumber(label, rawValue);
  if (!result.ok) return result;
  const parsed = result.value;
  if (requireInteger && !Number.isInteger(parsed)) {
    return { ok: false, message: `${label} must be an integer.` };
  }
  const range = metadata?.range;
  if (range && (parsed < range.min || parsed > range.max)) {
    return { ok: false, message: `${label} must be between ${range.min} and ${range.max}.` };
  }
  if (!range?.step || range.step <= 0) return { ok: true, value: parsed };
  const anchor = range.anchor ?? range.min;
  return { ok: true, value: Number(formatSteppedNumber(snapNumberToStep(parsed, range.step, anchor), range.step)) };
}
