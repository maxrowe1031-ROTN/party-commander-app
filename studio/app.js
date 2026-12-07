// Studio static inspector. Boundary rules (docs/studio.md): read state only
// through the core's public queries, change it only through commands, never
// re-implement domain rules. It shares the app's controller module and
// stored-run storage — no privileged access of any kind.

import { createController } from '../src/controller.js';
import { createOllamaProvider } from '../src/provider/ollama.js';
import { ENTITY_TYPES } from '../src/core/schema.js';
import { listRuns, loadRun } from '../src/view/storage.js';

const controller = createController();
const el = (id) => document.getElementById(id);
const state = () => controller.getState();

// ---------- loading runs ----------

function refreshRunList() {
  const select = el('saved-runs');
  select.replaceChildren(new Option('Saved runs…', ''));
  for (const run of listRuns()) select.append(new Option(run.label, run.key));
}

el('load-demo').addEventListener('click', async () => {
  try {
    const response = await fetch('../fixtures/demo-run.json');
    const result = controller.importRun(await response.json());
    setStatus(result.ok ? 'Demo run loaded.' : result.error);
    renderAll();
  } catch (err) {
    setStatus(`Could not load the demo run: ${err.message}`);
  }
});

el('saved-runs').addEventListener('change', () => {
  const key = el('saved-runs').value;
  if (!key) return;
  const stored = loadRun(key);
  if (!stored.ok) return setStatus(stored.error);
  const result = controller.importRun(stored.data);
  setStatus(result.ok ? 'Run loaded.' : result.error);
  renderAll();
});

el('import-run').addEventListener('change', async () => {
  const file = el('import-run').files[0];
  if (!file) return;
  try {
    const result = controller.importRun(JSON.parse(await file.text()));
    setStatus(result.ok ? `Imported ${file.name}.` : result.error);
    renderAll();
  } catch (err) {
    setStatus(`Import failed: ${err.message}`);
  }
});

el('replay').addEventListener('click', async () => {
  const source = state().source;
  if (!source) return;
  const provider = createOllamaProvider({ baseUrl: el('base-url').value, model: el('model').value });
  setStatus('Replaying through the pipeline…');
  el('replay').disabled = true;
  try {
    const result = await controller.runPipeline({ text: source.text, provider });
    setStatus(result.ok ? 'Replay complete.' : `Replay failed: ${result.error}`);
  } catch (err) {
    setStatus(`Replay error: ${err.message}`);
  } finally {
    el('replay').disabled = false;
    renderAll();
  }
});

function setStatus(text) {
  el('status').textContent = text;
}

// ---------- rendering ----------

function renderAll() {
  const s = state();
  el('root').hidden = s.source === null;
  el('replay').disabled = s.source === null;
  if (s.source === null) return;

  renderOverview(s);
  renderRouting(s);
  renderDistributions(s);
  renderThresholds(s);
  renderTraces(s);
  renderCorrections(s);
}

function renderOverview(s) {
  const counts = [
    `source ${s.source.sourceId}`,
    `${s.chunks.length} chunks`,
    `${s.entities.length} entities`,
    `${s.relationships.length} relationships`,
    `${s.issues.length} issues`,
    `${s.corrections.length} corrections`,
  ];
  el('overview').textContent = counts.join(' · ');
  // graph standing, from the same query the app reads (controller.getGraph)
  const { entities: e, relationships: r } = controller.getGraph().counts;
  const standing = document.createElement('div');
  standing.className = 'note';
  standing.textContent =
    `graph standing — entities: ${e.byAI} in by auto-accept · ${e.byYou} in by human · ${e.waiting} waiting · ${e.out} out` +
    ` — relationships: ${r.in} in · ${r.waiting} waiting on an end · ${r.out} out` +
    (s.config.reviewEverything ? ' — review-everything is ON' : '');
  el('overview').append(standing);
  // silent-failure signal (Brain: make failure loud): a run with zero
  // held/review records deserves suspicion, not celebration.
  const flagged = s.queue.filter((q) => q.route !== 'auto-accept').length;
  if (flagged === 0 && s.queue.length > 0) {
    const warning = document.createElement('div');
    warning.className = 'note';
    warning.textContent =
      '⚠ Nothing routed to review or hold. Perfect runs are rare — check thresholds before trusting this one.';
    el('overview').append(document.createElement('br'), warning);
  }
}

function renderRouting(s) {
  const table = el('routing-table');
  table.replaceChildren();
  const header = table.insertRow();
  for (const text of ['route', 'entities', 'relationships', 'decided']) {
    const th = document.createElement('th');
    th.textContent = text;
    header.append(th);
  }
  for (const route of ['auto-accept', 'review', 'hold']) {
    const items = s.queue.filter((q) => q.route === route);
    const row = table.insertRow();
    row.insertCell().textContent = route;
    row.insertCell().textContent = items.filter((q) => q.recordKind === 'entity').length;
    row.insertCell().textContent = items.filter((q) => q.recordKind === 'relationship').length;
    row.insertCell().textContent = items.filter((q) => q.decision).length;
  }
}

function renderDistributions(s) {
  const container = el('distributions');
  container.replaceChildren();
  for (const type of ENTITY_TYPES) {
    const records = s.entities.filter((e) => e.type === type);
    if (records.length === 0) continue;
    const heading = document.createElement('div');
    heading.className = 'mono';
    heading.textContent = `${type} (${records.length})`;
    container.append(heading);
    const buckets = Array(10).fill(0);
    for (const record of records) {
      buckets[Math.min(9, Math.floor(record.confidence * 10))]++;
    }
    buckets.forEach((count, i) => {
      if (count === 0) return;
      const row = document.createElement('div');
      row.className = 'bar-row';
      const label = document.createElement('span');
      label.className = 'mono';
      label.textContent = `${(i / 10).toFixed(1)}–${((i + 1) / 10).toFixed(1)}`;
      const bar = document.createElement('div');
      bar.className = 'bar';
      const fill = document.createElement('span');
      fill.style.width = `${(count / records.length) * 100}%`;
      bar.append(fill);
      const n = document.createElement('span');
      n.textContent = count;
      row.append(label, bar, n);
      container.append(row);
    });
  }
}

function renderThresholds(s) {
  const grid = el('thresholds-grid');
  const config = s.config.thresholds;
  grid.replaceChildren();
  grid.append(cell(''), cell('auto-accept ≥'), cell('hold <'));
  for (const type of ['default', ...ENTITY_TYPES]) {
    grid.append(cell(type));
    for (const key of ['autoAccept', 'hold']) {
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.max = '1';
      input.step = '0.05';
      input.dataset.type = type;
      input.dataset.key = key;
      input.value = config[type]?.[key] ?? '';
      grid.append(input);
    }
  }
  function cell(text) {
    const div = document.createElement('div');
    div.className = 'mono';
    div.textContent = text;
    return div;
  }
}

el('apply-thresholds').addEventListener('click', () => {
  const config = {};
  for (const input of el('thresholds-grid').querySelectorAll('input')) {
    if (input.value === '') continue;
    config[input.dataset.type] ??= {};
    config[input.dataset.type][input.dataset.key] = Number(input.value);
  }
  config.default = { autoAccept: 0.8, hold: 0.4, ...config.default };
  const result = controller.setThresholds(config);
  setStatus(result.ok ? 'Thresholds applied.' : result.error);
  renderAll();
});

function renderTraces(s) {
  const container = el('traces');
  container.replaceChildren();
  for (const chunk of s.chunks) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const stages = chunk.stageTrace.map((t) => `${t.stage}×${t.attempts}`).join(' → ') || 'no stages ran';
    summary.textContent = `${chunk.id} · ${chunk.classification ?? 'unclassified'} · ${stages}`;
    details.append(summary);

    const text = document.createElement('pre');
    text.textContent = chunk.text;
    details.append(text);

    for (const trace of chunk.stageTrace) {
      const traceDetails = document.createElement('details');
      const traceSummary = document.createElement('summary');
      traceSummary.textContent = `${trace.stage} · ${trace.promptVersion} · ${trace.attempts} attempt${trace.attempts === 1 ? '' : 's'}`;
      traceDetails.append(traceSummary);
      const raw = document.createElement('pre');
      raw.textContent = trace.raw ?? '(no response captured)';
      traceDetails.append(raw);
      details.append(traceDetails);
    }
    container.append(details);
  }
}

function renderCorrections(s) {
  const table = el('corrections-table');
  table.replaceChildren();
  const header = table.insertRow();
  for (const text of ['record', 'field', 'crew wrote', 'you wrote', 'type', 'prompt']) {
    const th = document.createElement('th');
    th.textContent = text;
    header.append(th);
  }
  if (s.corrections.length === 0) {
    const row = table.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 6;
    cell.className = 'note';
    cell.textContent = 'No corrections yet. They accumulate here as calibration data (ticket 003).';
    return;
  }
  for (const c of s.corrections) {
    const row = table.insertRow();
    row.insertCell().textContent = c.recordId;
    row.insertCell().textContent = c.field;
    row.insertCell().textContent = c.aiValue ?? '—';
    row.insertCell().textContent = c.userValue;
    row.insertCell().textContent = c.correctionType;
    row.insertCell().textContent = c.promptVersion;
  }
}

refreshRunList();
renderAll();
