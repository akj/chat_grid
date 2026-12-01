import type { GameMode } from '../state/gameState';

type Routes = { mode: GameMode; commandPaletteReturnMode: GameMode; helpViewerReturnMode: GameMode };

/** Keep local navigation from returning to an interaction the server has ended. */
export function closeItemSessionUi(routes: Routes, kind: 'interaction' | 'piano', matched: boolean): Routes {
  if (!matched) return routes;
  const ended = (mode: GameMode) => kind === 'piano'
    ? mode === 'pianoUse'
    : mode === 'itemInteraction' || mode === 'itemInteractionText';
  const closesPalette = ended(routes.commandPaletteReturnMode);
  return {
    mode: routes.mode === 'commandPalette' && closesPalette ? 'normal' : routes.mode,
    commandPaletteReturnMode: closesPalette ? 'normal' : routes.commandPaletteReturnMode,
    helpViewerReturnMode: ended(routes.helpViewerReturnMode) ? 'normal' : routes.helpViewerReturnMode,
  };
}
