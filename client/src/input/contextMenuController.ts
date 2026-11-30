/** Distinguishes a menu-key request from a right-click or touch/pen gesture. */
export function isKeyboardContextMenu(event: MouseEvent): boolean {
  const pointerType = 'pointerType' in event ? event.pointerType : '';
  return event.button !== 2 && pointerType !== 'touch' && pointerType !== 'pen';
}

/** Tracks a handled menu key until the browser's separate menu request arrives. */
export function createKeyboardContextMenuGuard(...surfaces: HTMLElement[]) {
  let pending = false;
  const clear = () => {
    pending = false;
    document.removeEventListener('pointerdown', clear, true);
    document.removeEventListener('keydown', clear, true);
  };
  for (const surface of surfaces) {
    surface.addEventListener('focusout', ({ relatedTarget }) => {
      if (!(relatedTarget instanceof Node) || !surfaces.some((element) => element.contains(relatedTarget))) clear();
    });
  }
  return {
    arm: () => {
      pending = true;
      document.addEventListener('pointerdown', clear, true);
      document.addEventListener('keydown', clear, true);
    },
    cancelFollowUp: (event: MouseEvent): boolean => {
      if (!pending) return false;
      clear();
      event.preventDefault();
      return true;
    },
  };
}

export function setupGridContextMenu(
  canvas: HTMLCanvasElement,
  handlesKeyboardMenu: () => boolean,
  onPointerContextMenu: (event: MouseEvent) => void,
): () => void {
  const guard = createKeyboardContextMenuGuard(canvas);
  canvas.addEventListener('contextmenu', (event) => {
    if (guard.cancelFollowUp(event)) return;
    if (isKeyboardContextMenu(event)) {
      // Firefox can dispatch this separately after keydown has opened the palette.
      if (document.activeElement === canvas && handlesKeyboardMenu()) event.preventDefault();
      return;
    }
    onPointerContextMenu(event);
  });
  return guard.arm;
}
