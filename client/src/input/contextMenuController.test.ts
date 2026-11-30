// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { setupGridContextMenu } from './contextMenuController';

function contextMenu(target: Element, button = 0): MouseEvent {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button });
  target.dispatchEvent(event);
  return event;
}

describe('grid context menus', () => {
  it('cancels the separate keyboard contextmenu while leaving pointer requests to item hit testing', () => {
    document.body.innerHTML = '<canvas tabindex="0"></canvas><input>';
    const canvas = document.querySelector('canvas')!;
    const input = document.querySelector('input')!;
    const handlesKeyboardMenu = vi.fn(() => true);
    const openPointerMenu = vi.fn((event: MouseEvent) => {
      if (event.clientX === 5) event.preventDefault();
    });
    setupGridContextMenu(canvas, handlesKeyboardMenu, openPointerMenu);
    canvas.focus();

    expect(contextMenu(canvas).defaultPrevented).toBe(true);
    expect(openPointerMenu).not.toHaveBeenCalled();
    expect(contextMenu(canvas, 2).defaultPrevented).toBe(false);
    const overItem = new MouseEvent('contextmenu', { cancelable: true, button: 2, clientX: 5 });
    canvas.dispatchEvent(overItem);
    expect(overItem.defaultPrevented).toBe(true);
    expect(openPointerMenu).toHaveBeenCalledTimes(2);

    handlesKeyboardMenu.mockReturnValue(false);
    expect(contextMenu(canvas).defaultPrevented).toBe(false);
    handlesKeyboardMenu.mockReturnValue(true);
    input.focus();
    expect(contextMenu(canvas).defaultPrevented).toBe(false);
    expect(contextMenu(input).defaultPrevented).toBe(false);
    expect(contextMenu(input, 2).defaultPrevented).toBe(false);
  });
});
