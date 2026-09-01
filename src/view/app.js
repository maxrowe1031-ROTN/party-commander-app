// View layer: renders state and gathers intent. It reads core state only
// through controller.getState() and changes it only by submitting commands —
// no domain rules live here. XLSX files are converted to rows at this
// boundary (vendored SheetJS, read path only); everything after is core.

import { createController } from '../controller.js';
import { createOllamaProvider } from '../provider/ollama.js';
import { createAnthropicProvider } from '../provider/anthropic.js';
import { rowsToGuideText } from '../core/csv.js';
import { ENTITY_TYPES } from '../core/schema.js';
import { listRuns, saveRun, loadRun } from './storage.js';

const controller = createController();
let format = 'text';
let deckIndex = 0;
let correcting = false;

const el = (id) => document.getElementById(id);
const state = () => controller.getState();

// ---------- input plumbing ----------

function setGuide(text, newFormat, note = '') {
  el('guide-text').value = text;
  format = newFormat;
  el('file-note').textContent = note;
}

el('load-demo').addEventListener('click', async () => {
  try {
    const response = await fetch('./fixtures/demo-run.json');
    const result = controller.importRun(await response.json());
    if (!result.ok) {
      el('run-status').textContent = result.error;
      return;
    }
    deckIndex = 0;
    correcting = false;
    renderAll();
    el('run-status').textContent = 'Demo run loaded — the queue below is yours.';
    document.getElementById('results-root').scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    el('run-status').textContent = `Could not load the demo run: ${err.message}`;
  }
});

el('load-fixture').addEventListener('click', async () => {
  const response = await fetch('./fixtures/sample-guide.txt');
  setGuide(await response.text(), 'text');
});

el('guide-text').addEventListener('input', () => {
  format = 'text';
  el('file-note').textContent = '';
});

el('guide-file').addEventListener('change', async () => {
  const file = el('guide-file').files[0];
  if (!file) return;
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf')) {
    el('file-note').textContent = 'Extracting PDF text…';
    const pdfjs = await import('../../vendor/pdfjs-6.3.289/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      '../../vendor/pdfjs-6.3.289/pdf.worker.min.mjs',
      import.meta.url,
    ).href;
    const { itemsToGuideText } = await import('../core/pdf-text.js');
    const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    const pages = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const content = await (await doc.getPage(p)).getTextContent();
      pages.push(
        content.items.map((item) => ({
          str: item.str,
          x: item.transform[4],
          y: item.transform[5],
        })),
      );
    }
    setGuide(itemsToGuideText(...pages), 'text', `Extracted ${doc.numPages} page${doc.numPages === 1 ? '' : 's'} from ${file.name} — check the text before running`);
  } else if (name.endsWith('.xlsx')) {
    const XLSX = await import('../../vendor/xlsx-0.20.3/xlsx.mjs');
    const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
    setGuide(rowsToGuideText(rows), 'text', `Converted ${file.name} (sheet "${workbook.SheetNames[0]}")`);
  } else if (name.endsWith('.csv')) {
    setGuide(await file.text(), 'csv', `Loaded ${file.name} as CSV`);
  } else {
    setGuide(await file.text(), 'text', `Loaded ${file.name} as plain text`);
  }
});

// ---------- provider selection ----------
// The API key lives in localStorage on this machine only. It never enters
// controller state, exports, or saved runs — the provider is built here at
// the view boundary per call.

const KEY_STORAGE = 'party-commander:anthropic-key';
const PROVIDER_DEFAULTS = {
  ollama: { model: 'llama3.2:3b' },
  anthropic: { model: 'claude-haiku-4-5-20251001' },
};

function providerKind() {
  return el('provider').value;
}

el('provider').addEventListener('change', () => {
  const kind = providerKind();
  el('base-url-label').hidden = kind !== 'ollama';
  el('api-key-label').hidden = kind !== 'anthropic';
  el('key-note').hidden = kind !== 'anthropic';
  el('model').value = PROVIDER_DEFAULTS[kind].model;
  if (kind === 'anthropic') {
    try {
      el('api-key').value = localStorage.getItem(KEY_STORAGE) ?? '';
    } catch { /* storage unavailable — key stays session-only */ }
  }
});

el('api-key').addEventListener('change', () => {
  try {
    localStorage.setItem(KEY_STORAGE, el('api-key').value);
  } catch { /* storage unavailable — key stays session-only */ }
});

function buildProvider() {
  if (providerKind() === 'anthropic') {
    const apiKey = el('api-key').value.trim();
    if (!apiKey) return { error: 'Paste your Anthropic API key first.' };
    return { provider: createAnthropicProvider({ apiKey, model: el('model').value }) };
  }
  return {
    provider: createOllamaProvider({ baseUrl: el('base-url').value, model: el('model').value }),
  };
}

el('run').addEventListener('click', async () => {
  const built = buildProvider();
  if (built.error) {
    el('run-status').textContent = built.error;
    return;
  }
  const provider = built.provider;
  el('run-status').textContent = 'Crew working…';
  el('run').disabled = true;
  try {
    const result = await controller.runPipeline({
      text: el('guide-text').value,
      format,
      provider,
      onProgress: ({ chunkIndex, chunkCount }) => {
        el('run-status').textContent = `Crew working… chunk ${chunkIndex} of ${chunkCount}`;
      },
    });
    if (!result.ok) {
      el('run-status').textContent = `Run failed: ${result.error}`;
      return;
    }
    deckIndex = 0;
    correcting = false;
    renderAll();
    el('run-status').textContent = 'Run complete.';
  } catch (err) {
    el('run-status').textContent = `Unexpected error: ${err.message}`;
  } finally {
    el('run').disabled = false;
  }
});

// ---------- saved runs ----------

function refreshRunList() {
  const select = el('saved-runs');
  select.replaceChildren(new Option('Saved runs…', ''));
  for (const run of listRuns()) select.append(new Option(run.label, run.key));
}

el('save-run').addEventListener('click', () => {
  const result = saveRun(controller.exportRun());
  el('run-status').textContent = result.ok ? 'Run saved on this machine.' : result.error;
  refreshRunList();
});

el('export-run').addEventListener('click', () => {
  const exported = controller.exportRun();
  const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `party-commander-run-${exported.source.sourceId}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});

el('import-run').addEventListener('change', async () => {
  const file = el('import-run').files[0];
  if (!file) return;
  try {
    const result = controller.importRun(JSON.parse(await file.text()));
    el('run-status').textContent = result.ok ? `Imported ${file.name}.` : result.error;
    if (result.ok) {
      deckIndex = 0;
      renderAll();
    }
  } catch (err) {
    el('run-status').textContent = `Import failed: ${err.message}`;
  }
});

el('saved-runs').addEventListener('change', () => {
  const key = el('saved-runs').value;
  if (!key) return;
  const stored = loadRun(key);
  if (!stored.ok) {
    el('run-status').textContent = stored.error;
    return;
  }
  const result = controller.importRun(stored.data);
  el('run-status').textContent = result.ok ? 'Run loaded.' : result.error;
  if (result.ok) {
    deckIndex = 0;
    renderAll();
  }
});

// ---------- thresholds ----------

function renderThresholds() {
  const grid = el('thresholds-grid');
  const config = state().config.thresholds;
  grid.replaceChildren();
  grid.append(cell(''), cellHead('auto-accept ≥'), cellHead('hold <'));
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
      input.placeholder = type === 'default' ? '' : String(config.default[key]);
      grid.append(input);
    }
  }
  function cell(text) { const d = document.createElement('div'); d.textContent = text; return d; }
  function cellHead(text) { const d = cell(text); d.className = 'head'; return d; }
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
  el('run-status').textContent = result.ok ? 'Thresholds applied; queue re-routed.' : result.error;
  renderAll();
});

// ---------- the deck ----------

function undecidedItems(s) {
  const order = { review: 0, hold: 1 };
  return s.queue
    .filter((q) => q.decision === null && (q.route === 'review' || q.route === 'hold'))
    .sort((a, b) => order[a.route] - order[b.route]);
}

function recordOf(s, item) {
  const pool = item.recordKind === 'entity' ? s.entities : s.relationships;
  return pool.find((r) => r.id === item.recordId);
}

function recordTitle(record) {
  if (record.kind) return `${record.kind}: ${record.from} → ${record.to}`;
  return `${record.type}: ${Object.values(record.fields)[0] ?? ''}`;
}

function decide(action) {
  const s = state();
  const items = undecidedItems(s);
  if (items.length === 0) return;
  const item = items[Math.min(deckIndex, items.length - 1)];

  if (action === 'skip') {
    deckIndex = (deckIndex + 1) % items.length;
    correcting = false;
    renderAll();
    return;
  }
  if (action === 'correct') {
    if (recordOf(s, item).kind) return; // relationships have no fields to correct
    correcting = true;
    renderAll();
    return;
  }
  const result =
    action === 'approve' ? controller.approveRecord(item.recordId) : controller.holdRecord(item.recordId);
  if (!result.ok) el('run-status').textContent = result.error;
  correcting = false;
  renderAll();
}

document.addEventListener('keydown', (event) => {
  if (event.target.matches('input, textarea, select') || el('results-root').hidden) return;
  const actions = { a: 'approve', c: 'correct', h: 'hold', s: 'skip' };
  const action = actions[event.key.toLowerCase()];
  if (action) {
    event.preventDefault();
    decide(action);
  }
});

function renderDeck(s) {
  const items = undecidedItems(s);
  const deck = el('deck');
  deck.replaceChildren();

  if (items.length === 0) {
    el('deck-count').textContent = 'Queue clear';
    const done = document.createElement('div');
    done.className = 'note';
    done.textContent = 'Nothing needs you. The graph below is what you commanded.';
    deck.append(done);
    return;
  }

  deckIndex = Math.min(deckIndex, items.length - 1);
  const item = items[deckIndex];
  const record = recordOf(s, item);
  el('deck-count').textContent = `${items.length} need${items.length === 1 ? 's' : ''} a decision · ${deckIndex + 1} of ${items.length} under the light`;

  const card = document.createElement('div');
  card.id = 'deck-card';
  if (item.route === 'hold') card.classList.add('hold-route');

  const type = document.createElement('div');
  type.className = 'record-type';
  type.textContent = record.kind
    ? `relationship · ${record.kind}`
    : `${record.type} · ${record.id}`;
  card.append(type);

  const title = document.createElement('div');
  title.className = 'record-title';
  title.textContent = record.kind
    ? `${labelFor(s, record.from)} → ${labelFor(s, record.to)}`
    : Object.values(record.fields)[0] ?? '(no value)';
  card.append(title);

  const reason = document.createElement('div');
  reason.className = 'reason';
  reason.textContent = `Why it's here: ${item.reason} · confidence ${record.confidence}`;
  card.append(reason);

  if (!record.kind) {
    card.append(fieldsTable(record));
    if (record.conflicts) {
      const conflict = document.createElement('div');
      conflict.className = 'issue';
      conflict.textContent =
        'Kept conflicting values: ' +
        Object.entries(record.conflicts)
          .map(([k, values]) => `${k}: ${values.join(' | ')}`)
          .join(' · ');
      card.append(conflict);
    }
  }

  const source = document.createElement('div');
  source.className = 'source-text';
  source.textContent = record.provenance.originalSourceText;
  card.append(source);

  const decideRow = document.createElement('div');
  decideRow.className = 'decide';
  if (correcting) {
    decideRow.append(
      consoleButton('Save correction', 'correct', () => {
        const patch = {};
        for (const input of card.querySelectorAll('.fields-table input')) {
          patch[input.dataset.field] = input.value;
        }
        const result = controller.correctRecord(record.id, patch);
        if (!result.ok) {
          el('run-status').textContent = result.errors
            ? result.errors.map((e) => `${e.path}: ${e.message}`).join('; ')
            : result.error;
          return;
        }
        correcting = false;
        renderAll();
      }),
      consoleButton('Cancel', 'quiet', () => {
        correcting = false;
        renderAll();
      }),
    );
  } else {
    decideRow.append(
      consoleButton('Approve', 'approve', () => decide('approve'), 'A'),
      ...(record.kind ? [] : [consoleButton('Correct', 'correct', () => decide('correct'), 'C')]),
      consoleButton('Hold', 'hold', () => decide('hold'), 'H'),
      consoleButton('Skip', 'quiet', () => decide('skip'), 'S'),
    );
  }
  card.append(decideRow);
  deck.append(card);

  function fieldsTable(entity) {
    const table = document.createElement('table');
    table.className = 'fields-table';
    for (const [key, value] of Object.entries(entity.fields)) {
      const tr = table.insertRow();
      tr.insertCell().textContent = key;
      const valueCell = tr.insertCell();
      if (correcting) {
        const input = document.createElement('input');
        input.value = value;
        input.dataset.field = key;
        valueCell.append(input);
      } else {
        valueCell.textContent = value;
      }
    }
    return table;
  }
}

function consoleButton(text, className, onClick, key) {
  const button = document.createElement('button');
  button.className = className;
  button.textContent = text;
  if (key) {
    const kbd = document.createElement('kbd');
    kbd.textContent = key;
    button.append(kbd);
  }
  button.addEventListener('click', onClick);
  return button;
}

// ---------- lists ----------

function labelFor(s, recordId) {
  const record = s.entities.find((e) => e.id === recordId);
  return record ? `${record.type} “${Object.values(record.fields)[0] ?? ''}”` : recordId;
}

function listRow(s, record, extra = '') {
  const row = document.createElement('div');
  row.className = 'list-row';
  const badge = document.createElement('span');
  badge.className = `badge ${record.status}`;
  badge.textContent = record.status;
  const label = document.createElement('span');
  label.textContent = record.kind
    ? `${labelFor(s, record.from)} —${record.kind}→ ${labelFor(s, record.to)}`
    : recordTitle(record);
  const meta = document.createElement('span');
  meta.className = 'mono';
  meta.textContent = `conf ${record.confidence}${extra}`;
  row.append(badge, label, meta);
  return row;
}

function renderCueStrip(s) {
  const strip = el('cue-strip');
  strip.replaceChildren();
  const items = undecidedItems(s);
  const currentId = items[Math.min(deckIndex, items.length - 1)]?.recordId;
  for (const item of s.queue) {
    const cue = document.createElement('span');
    cue.className = `cue ${item.decision ? 'decided' : item.route}`;
    if (item.recordId === currentId) cue.classList.add('current');
    cue.title = `${item.recordId} · ${item.decision ?? item.route}`;
    strip.append(cue);
  }
}

function renderAll() {
  const s = state();
  el('results-root').hidden = s.source === null;
  el('save-run').disabled = s.source === null;
  el('export-run').disabled = s.source === null;
  if (s.source === null) return;

  renderCueStrip(s);
  renderDeck(s);
  renderThresholds();

  const issues = el('issues-block');
  issues.replaceChildren();
  for (const issue of s.issues) {
    const div = document.createElement('div');
    div.className = 'issue';
    div.textContent = `Crew issue [${issue.stage}] chunk ${issue.chunkId}: ${issue.reason}`;
    issues.append(div);
  }

  const auto = el('auto-list');
  auto.replaceChildren(...s.entities.filter((e) => e.status === 'auto-accepted').map((e) => listRow(s, e)));

  const decided = el('decided-list');
  decided.replaceChildren(
    ...s.entities
      .filter((e) => e.decision)
      .map((e) => listRow(s, e, ` · ${e.decision.decision} ${e.decision.decidedAt.slice(11, 16)}`)),
  );

  const rels = el('rel-list');
  rels.replaceChildren(...s.relationships.map((r) => listRow(s, r)));
}

refreshRunList();
renderThresholds();
