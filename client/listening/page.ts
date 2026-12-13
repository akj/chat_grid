import { createPendingAnnouncement } from '../src/input/pendingAnnouncement';
import { scenarios, type Measurement, type Replay } from './scenarios';
import type { Result, Run } from './server';

const params = new URLSearchParams(location.search);
const runId = params.get('run');
const endpoint = '/__listening/' + encodeURIComponent(runId ?? '');
const byId = (id: string) => document.getElementById(id)!;
const failure = byId('error');
const history = document.querySelector('ol')!;
const status = document.querySelector('output')!;

function describe(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function build(run: Run) {
  return `${run.branch} · ${run.commit.slice(0, 8)}${run.dirty ? ' with local changes' : ''}`;
}

function measured(check: Measurement) {
  return `Automatic check · ${check.passed ? 'Pass' : 'Fail'}. ${check.detail}`;
}

function resultItem(row: Result) {
  const item = document.createElement('li');
  const verdict = document.createElement('strong');
  verdict.textContent = `${row.title} · ${row.verdict}`;
  const meta = document.createElement('small');
  const scope = row.run.id === runId ? 'This run' : 'Another run';
  meta.textContent = `${new Date(row.at).toLocaleString()} · ${scope} · ${build(row.run)}`;
  item.append(verdict, meta);
  if (row.notes) {
    const notes = document.createElement('p');
    notes.textContent = row.notes;
    item.append(notes);
  }
  if (row.measurement) {
    const check = document.createElement('p');
    check.textContent = measured(row.measurement);
    item.append(check);
  }
  return item;
}

function showLibrary(run: Run, results: Result[], home: string) {
  const reviewed = new Set(results.filter(row => row.run.id === run.id).map(row => row.scenario));
  for (const scenario of scenarios) {
    const pending = run.requested.includes(scenario.id) && !reviewed.has(scenario.id);
    const group = byId(pending ? 'awaiting' : 'available');
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = home + '&test=' + encodeURIComponent(scenario.id);
    link.textContent = scenario.title;
    const mode = document.createElement('small');
    mode.textContent = scenario.render ? 'Replay' : 'Temporary grid';
    item.append(link, mode);
    group.querySelector('ul')!.append(item);
    group.hidden = false;
  }
  byId('library').hidden = false;
}

async function prepareReplay(test: Replay) {
  byId('player').hidden = false;
  const message = byId('measurement');
  const pending = createPendingAnnouncement(text => { message.textContent = text; });
  pending.start('Preparing audio…', () => true);
  window.addEventListener('pagehide', pending.cancel, { once: true });
  try {
    const { buffer, measurement } = await test.render();
    let output: AudioContext | undefined;
    let current: AudioBufferSourceNode | undefined;
    function stop() {
      current?.stop();
      current = undefined;
    }
    byId('stop').onclick = stop;
    window.addEventListener('pagehide', stop);
    byId('play').onclick = async () => {
      failure.textContent = '';
      stop();
      try {
        output ??= new AudioContext();
        const source = output.createBufferSource();
        source.buffer = buffer;
        source.connect(output.destination);
        source.onended = () => {
          source.disconnect();
          if (source === current) current = undefined;
        };
        source.start();
        current = source;
        await output.resume();
      } catch {
        stop();
        failure.textContent = 'Playback failed. Try Play from start again.';
      }
    };
    byId('controls').hidden = false;
    message.textContent = measurement ? 'Audio ready. ' + measured(measurement) : 'Audio ready.';
    return measurement;
  } catch (error) {
    message.textContent = `Could not prepare audio. ${describe(error)}`;
  } finally {
    pending.cancel();
  }
}

function setupForm(scenario: string, home: string, measurement?: Measurement) {
  const form = document.querySelector('form')!;
  const pending = createPendingAnnouncement(message => { status.textContent = message; });
  form.hidden = false;
  let saving = false;
  function draft() {
    const data = new FormData(form);
    return { verdict: data.get('verdict'), notes: data.get('notes') };
  }
  function hasDraft() {
    const { verdict, notes } = draft();
    return Boolean(notes || verdict);
  }
  window.onbeforeunload = event => {
    if (saving || hasDraft()) event.preventDefault();
  };
  byId('back').onclick = () => {
    if (saving || (hasDraft() && !confirm('Discard your unsaved result and go back to tests?'))) return;
    form.reset();
    location.assign(home);
  };
  form.oninput = () => {
    if (!saving) status.textContent = '';
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    const entry = draft();
    saving = true;
    status.textContent = '';
    pending.start('Saving result…', () => saving);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenario, ...entry, measurement }),
      });
      if (!response.ok) throw new Error(await response.text());
      const row: Result = await response.json();
      history.prepend(resultItem(row));
      byId('empty').hidden = true;
      const current = draft();
      const edited = current.notes !== entry.notes || current.verdict !== entry.verdict;
      if (!edited) form.reset();
      status.textContent = `${row.verdict}. Result saved.${edited ? ' New edits are still unsaved.' : ''}`;
    } catch (error) {
      status.textContent = `Could not save. Your notes are still here. ${describe(error)}`;
    } finally {
      saving = false;
      pending.cancel();
    }
  };
  window.addEventListener('pagehide', pending.cancel);
}

async function load() {
  if (!runId) throw new Error('Open the Listening Lab link printed by the runner.');
  const test = scenarios.find(item => item.id === params.get('test'));
  if (test) {
    document.title = test.title + ' | Chat Grid Listening Lab';
    document.querySelector('h1')!.textContent = test.title;
  }
  const response = await fetch(endpoint);
  if (!response.ok) throw new Error(await response.text());
  const { run, results }: { run: Run; results: Result[] } = await response.json();
  byId('build').textContent = build(run);
  const home = '?run=' + encodeURIComponent(run.id);
  if (test) {
    byId('instructions').textContent = test.instructions;
    byId('test').hidden = false;
    const measurement = test.render ? await prepareReplay(test) : undefined;
    if (!test.render) {
      const link = document.querySelector<HTMLAnchorElement>('#grid')!;
      link.href = '/?listen=' + encodeURIComponent(run.id);
      link.hidden = false;
    }
    setupForm(test.id, home, measurement);
    byId('history').querySelector('h2')!.textContent = 'Results for this test';
  } else {
    if (params.has('test')) failure.textContent = 'This test is unavailable. Choose another test below.';
    showLibrary(run, results, home);
    window.addEventListener('pageshow', event => {
      if (event.persisted) location.reload();
    });
  }
  for (const row of results) {
    if (!test || row.scenario === test.id) history.append(resultItem(row));
  }
  byId('empty').hidden = history.childElementCount > 0;
  byId('history').hidden = false;
}

load().catch(error => {
  byId('build').hidden = true;
  failure.textContent = `Could not load tests. ${describe(error)}`;
});
