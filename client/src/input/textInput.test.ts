import { describe, expect, it } from 'vitest';
import { applyTextInput, applyPastedText, describeBackspaceDeletedCharacter, shouldReplaceCurrentText } from './textInput';

describe('Unicode text editing', () => {
  it('counts code points and moves or deletes a whole supplementary character', () => {
    const typed = applyTextInput('😀', 'a', 1, 2);
    expect(typed).toEqual({ newString: 'a😀', newCursorPos: 3 });
    expect(applyTextInput('x', typed.newString, 3, 2).newString).toBe('a😀');
    expect(applyTextInput('arrowleft', 'a😀', 3, 2).newCursorPos).toBe(1);
    expect(applyTextInput('backspace', 'a😀', 3, 2)).toEqual({ newString: 'a', newCursorPos: 1 });
    expect(applyTextInput('delete', 'a😀', 1, 2).newString).toBe('a');
    expect(describeBackspaceDeletedCharacter('a😀', 3)).toBe('😀');
    expect(shouldReplaceCurrentText('Unidentified', '😀', true).shouldReplace).toBe(true);
  });

  it('pastes a complete message and preserves surrogate pairs at the limit', () => {
    const body = '😀'.repeat(500);
    expect(applyPastedText(body, '', 0, 500, false).newString).toBe(body);
    expect(applyPastedText('😀😀', 'a', 1, 2, false).newString).toBe('a😀');
  });
});
