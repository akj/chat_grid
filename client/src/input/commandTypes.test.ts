import { expect, it } from 'vitest';
import { formatCommandMenuLabel } from './commandTypes';
import { describeCharacter } from './textInput';

it('speaks shared punctuation names without changing ordinary shortcut labels', () => {
  expect(formatCommandMenuLabel({ label: 'Open chat', shortcut: '/' })).toBe('Open chat: slash');
  expect(formatCommandMenuLabel({ label: 'First message', shortcut: 'Shift+,' })).toBe('First message: Shift+comma');
  expect(formatCommandMenuLabel({ label: 'Add item', shortcut: 'Shift+A' })).toBe('Add item: Shift+A');
  expect(describeCharacter('__proto__')).toBe('__proto__');
});
