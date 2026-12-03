import type { CommandDescriptor } from './commandTypes';
import type { OptionSelectorEntry } from './optionSelector';
import type { PeerState } from '../state/gameState';

type UserActionsDeps = {
  actions: readonly OptionSelectorEntry[];
  getPeer: (id: string) => PeerState | undefined;
  isMuted: (peer: PeerState) => boolean;
  toggleMute: (peer: PeerState) => void;
  announce: (message: string) => void;
  sendPrivateMessage: (peer: PeerState) => void;
  teleport: (peer: PeerState) => void;
};

/** Render the grid's menu and keep each action pinned to the selected connection. */
export function getUserActions(peerId: string, deps: UserActionsDeps): Array<CommandDescriptor & { run: () => void }> {
  const peer = deps.getPeer(peerId);
  if (!peer) return [];
  const muteAction = deps.isMuted(peer) ? 'unmute' : 'mute';
  return deps.actions.filter(({ id }) => id === muteAction || id === 'message' || id === 'teleport')
    .map(({ id, label, tooltip }) => ({
      id, label, tooltip: tooltip ?? '', section: 'User actions', shortcut: '',
      run: () => {
        const current = deps.getPeer(peerId);
        if (!current) {
          deps.announce(`${peer.nickname} has left.`);
          return;
        }
        if (!deps.actions.some((action) => action.id === id)) {
          deps.announce('This user action is no longer available.');
          return;
        }
        if (id === 'teleport') deps.teleport(current);
        else if (id === 'message') deps.sendPrivateMessage(current);
        else {
          const shouldMute = id === 'mute';
          if (deps.isMuted(current) !== shouldMute) deps.toggleMute(current);
          deps.announce(`${current.nickname} ${shouldMute ? 'muted' : 'unmuted'} for you.`);
        }
      },
    }));
}
