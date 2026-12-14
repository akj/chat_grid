# Listening Lab

Use the Lab to hear a change without gathering players or building a scene. A listener and a coding agent working in the same Git checkout can read the same results. Everything runs locally.

## Start a run

From a Git checkout, use Node.js 24 or newer and install the client dependencies once with `npm ci` in `client/`. For the temporary grid, also run `uv sync --locked --no-dev` in `server/`. Replays need only the client.

From `client/`, run one of these commands.

| Command | What opens |
| --- | --- |
| `npm run listen` | The full library and previous results |
| `npm run listen -- footsteps` | A request to review seven footsteps crossing in front of you |
| `npm run listen -- delayed-footstep clock` | Two requests, a delayed step and a walk past a ticking clock |

Open the printed library URL in a desktop browser such as Chrome or Firefox. A run with requests also prints a direct link for each test. Requested tests stay under **Awaiting review** until you save a result for them in this run. You can repeat any test.

The runner listens only on the loopback address printed in the terminal. If the browser is on another computer, forward that port privately and keep the same address and port in the browser. Keep the runner open while listening. Ctrl+C stops it and discards the temporary world.

## Listen and report

1. Pick a test and read what to listen for.
2. For a replay, use **Play from start** as often as you like. **Stop** cuts it short. The automatic check measures the rendered audio before output device settings. You can disagree with it.
3. For the clock, choose **Open temporary grid in a new tab**. The Lab starts a separate grid and signs you in as an ordinary player named `tester`. Some browsers, including Firefox, may block sound on entry. If you hear no ticking, press **2** twice to turn item sounds off and back on before you walk. Use the arrow keys to walk. Close that tab to return to the form. Reopening the grid in this run keeps your location. Start another run for a fresh world. Voice is off.
4. Choose **Pass**, **Fail** or **Unsure**, add optional notes and choose **Save result**. After the save confirmation, Tab reaches **Back to tests**. You can also stay and log another attempt.

## Read results

The library shows the newest results first. A test page shows its own history. Refresh to see another listener's work.

The runner prints the path to `listening/results.jsonl` under Git's common directory. Linked worktrees share this private file, even after a worktree is removed. Each launch gets a new run ID, the value of `run` in the link. Filter on `run.id` to find results for the current request. Each line records the time, test ID and title, verdict, notes, any separate automatic measurement and the run's branch, commit, local change flag and requested tests. Restart after editing code to record a new build.

The Lab skips damaged lines, warns in the terminal and preserves the original file. Results are plain text on this machine. They stay out of Git and the published client. Keep private information out of notes. Human listening is optional. CI uses a separate scratch file and checks the workflow in headless Chromium.

## Try a one-off replay

Create `client/listening/local/first-step.ts` before starting the runner. This directory is ignored by Git. The runner loads trusted local modules to find the tests, so keep browser-only work inside `render`.

```ts
import type { Replay } from '../scenarios';

export default {
  id: 'first-step',
  title: 'First step on its own',
  instructions: 'Listen for a clean attack without a click.',
  async render() {
    const response = await fetch('/sounds/steps/default/step-1.ogg');
    const context = new OfflineAudioContext(2, 48000, 48000);
    return { buffer: await context.decodeAudioData(await response.arrayBuffer()) };
  },
} satisfies Replay;
```

Run `npm run listen -- first-step`. Give each distinct test a unique lowercase ID starting with a letter. Digits and hyphens are allowed. An optional `measurement` alongside `buffer` contains `passed` and a short `detail`.

To keep a replay, move it into the tracked [replay list](../client/listening/replays.ts), remove the local copy and add a browser assertion for its expected behavior. The bundled replays use the client's audio engine. The [automated audio checks](audio-architecture.md) use the same delayed step.
