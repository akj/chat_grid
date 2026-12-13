import { replays } from './replays';

export type Measurement = { passed: boolean; detail: string };

type Description = { id: string; title: string; instructions: string };

export type Replay = Description & {
  render(): Promise<{ buffer: AudioBuffer; measurement?: Measurement }>;
};

const local = import.meta.glob<Replay>('./local/*.ts', { eager: true, import: 'default' });
const clock = {
  id: 'clock',
  title: 'Walk past a ticking clock',
  instructions: 'You sign in as tester. The clock starts two squares to your right. Before moving, listen for ticking. If the grid is silent, press 2 twice to turn item sounds off and back on. Walk right three times. Listen for the clock to center on the second step and move to your left on the third. Close the grid tab to record your result. Reopening it restores your position.',
};

export const scenarios: (Replay | (Description & { render?: never }))[] = [
  ...replays, clock, ...Object.values(local),
];
