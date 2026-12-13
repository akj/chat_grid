import { replays } from './replays';

export type Measurement = { passed: boolean; detail: string };

type Description = { id: string; title: string; instructions: string };

export type Replay = Description & {
  render(): Promise<{ buffer: AudioBuffer; measurement?: Measurement }>;
};

export type Run = {
  id: string;
  branch: string;
  commit: string;
  dirty: boolean;
  requested: string[];
};

export type Result = {
  at: string;
  run: Run;
  scenario: string;
  title: string;
  verdict: 'Pass' | 'Fail' | 'Unsure';
  notes: string;
  measurement?: Measurement;
};

const local = import.meta.glob<Replay>('./local/*.ts', { eager: true, import: 'default' });
const clock = {
  id: 'clock',
  title: 'Walk past a ticking clock',
  instructions: 'You sign in as tester. The clock starts two squares to your right. Walk right three times. Listen for it to center on the second step and move to your left on the third. Press 2 twice to stop and restore the item sound. Close the grid tab to record your result. Reopening it restores your position.',
};

export const scenarios: (Replay | (Description & { render?: never }))[] = [
  ...replays, clock, ...Object.values(local),
];
