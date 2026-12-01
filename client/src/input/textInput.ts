import characterNames from './characterNames.json';

function previousIndex(value: string, index: number): number {
  return index - (index >= 2 && (value.codePointAt(index - 2) ?? 0) > 0xffff ? 2 : 1);
}

function nextIndex(value: string, index: number): number {
  return index + ((value.codePointAt(index) ?? 0) > 0xffff ? 2 : 1);
}

export function applyTextInput(
  key: string,
  currentString: string,
  cursorPos: number,
  maxLength: number,
): { newString: string; newCursorPos: number } {
  let newString = currentString;
  let newCursorPos = cursorPos;
  const lowerKey = key.toLowerCase();

  if (lowerKey === 'arrowleft') {
    newCursorPos = Math.max(0, previousIndex(currentString, cursorPos));
  } else if (lowerKey === 'arrowright') {
    newCursorPos = Math.min(newString.length, nextIndex(currentString, cursorPos));
  } else if (lowerKey === 'backspace') {
    if (cursorPos > 0) {
      newString = newString.slice(0, previousIndex(currentString, cursorPos)) + newString.slice(cursorPos);
      newCursorPos = previousIndex(currentString, cursorPos);
    }
  } else if (lowerKey === 'delete') {
    if (cursorPos < newString.length) {
      newString = newString.slice(0, cursorPos) + newString.slice(nextIndex(currentString, cursorPos));
    }
  } else if (lowerKey === 'home') {
    newCursorPos = 0;
  } else if (lowerKey === 'end') {
    newCursorPos = newString.length;
  } else if (Array.from(key).length === 1 && Array.from(newString).length < maxLength) {
    newString = newString.slice(0, cursorPos) + key + newString.slice(cursorPos);
    newCursorPos = cursorPos + key.length;
  }

  return { newString, newCursorPos };
}

export function shouldReplaceCurrentText(
  code: string,
  key: string,
  replaceTextOnNextType: boolean,
): { replaceTextOnNextType: boolean; shouldReplace: boolean } {
  if (!replaceTextOnNextType) return { replaceTextOnNextType: false, shouldReplace: false };
  if (code === 'ArrowLeft' || code === 'ArrowRight' || code === 'Home' || code === 'End') {
    return { replaceTextOnNextType: false, shouldReplace: false };
  }
  if (code === 'Backspace' || code === 'Delete') {
    return { replaceTextOnNextType: false, shouldReplace: false };
  }
  if (Array.from(key).length === 1) {
    return { replaceTextOnNextType: false, shouldReplace: true };
  }
  return { replaceTextOnNextType: true, shouldReplace: false };
}

export function normalizePastedText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, ' ')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
}

export function applyPastedText(
  raw: string,
  currentString: string,
  cursorPos: number,
  maxLength: number,
  replaceTextOnNextType: boolean,
): { handled: boolean; newString: string; newCursorPos: number; replaceTextOnNextType: boolean } {
  const text = normalizePastedText(raw);
  if (!text) {
    return { handled: true, newString: currentString, newCursorPos: cursorPos, replaceTextOnNextType };
  }
  if (replaceTextOnNextType) {
    const replacement = Array.from(text).slice(0, maxLength).join('');
    return {
      handled: true,
      newString: replacement,
      newCursorPos: replacement.length,
      replaceTextOnNextType: false,
    };
  }
  const available = Math.max(0, maxLength - Array.from(currentString).length);
  if (available <= 0) {
    return { handled: true, newString: currentString, newCursorPos: cursorPos, replaceTextOnNextType: false };
  }
  const insert = Array.from(text).slice(0, available).join('');
  return {
    handled: true,
    newString: currentString.slice(0, cursorPos) + insert + currentString.slice(cursorPos),
    newCursorPos: cursorPos + insert.length,
    replaceTextOnNextType: false,
  };
}

export function mapTextInputKey(code: string, key: string): string {
  if (code === 'ArrowLeft') return 'arrowleft';
  if (code === 'ArrowRight') return 'arrowright';
  if (code === 'Backspace') return 'backspace';
  if (code === 'Delete') return 'delete';
  if (code === 'Home') return 'home';
  if (code === 'End') return 'end';
  return key;
}

/** Returns whether a character should be treated as part of a word for Ctrl+Arrow navigation. */
function isWordCharacter(ch: string): boolean {
  return /[A-Za-z0-9_'\u2019]/.test(ch);
}

export function moveCursorWordLeft(text: string, cursorPos: number): number {
  if (cursorPos <= 0) return 0;
  let pos = previousIndex(text, cursorPos);
  while (pos > 0 && !isWordCharacter(text[pos])) pos -= 1;
  while (pos > 0 && isWordCharacter(text[pos - 1])) pos -= 1;
  return pos;
}

export function moveCursorWordRight(text: string, cursorPos: number): number {
  let pos = cursorPos;
  while (pos < text.length && isWordCharacter(text[pos])) pos += 1;
  while (pos < text.length && !isWordCharacter(text[pos])) pos += 1;
  return pos;
}

/** Returns the contiguous word under the current cursor index, or null when none. */
function wordAtCursor(text: string, cursorPos: number): string | null {
  if (cursorPos < 0 || cursorPos >= text.length || !isWordCharacter(text[cursorPos])) {
    return null;
  }
  let start = cursorPos;
  while (start > 0 && isWordCharacter(text[start - 1])) start -= 1;
  let end = nextIndex(text, cursorPos);
  while (end < text.length && isWordCharacter(text[end])) end += 1;
  return text.slice(start, end);
}

const CHARACTER_NAMES = new Map(Object.entries(characterNames));

export function describeCharacter(ch: string): string {
  return CHARACTER_NAMES.get(ch) ?? ch;
}

export function describeCursorCharacter(text: string, cursorPos: number): string | null {
  if (cursorPos < 0 || cursorPos > text.length) return null;
  if (cursorPos === text.length) return 'space';
  return describeCharacter(text.slice(cursorPos, nextIndex(text, cursorPos)));
}

export function describeCursorWordOrCharacter(text: string, cursorPos: number): string | null {
  if (cursorPos === text.length) return 'space';
  const word = wordAtCursor(text, cursorPos);
  if (word) return word;
  return describeCursorCharacter(text, cursorPos);
}

export function describeBackspaceDeletedCharacter(text: string, cursorPos: number): string | null {
  if (cursorPos <= 0 || cursorPos > text.length) return null;
  return describeCharacter(text.slice(previousIndex(text, cursorPos), cursorPos));
}

export function describeDeleteDeletedCharacter(text: string, cursorPos: number): string | null {
  if (cursorPos < 0 || cursorPos >= text.length) return null;
  return describeCharacter(text.slice(cursorPos, nextIndex(text, cursorPos)));
}
