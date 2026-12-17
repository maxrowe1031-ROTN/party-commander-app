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
import { createWorkspace } from './workspace.js';
import { typeWord } from './words.js';

const controller = createController();
let format = 'text';
let sample = false; // the loaded run is the shipped sample

const el = (id) => document.getElementById(id);
const state = () => controller.getState();

const workspace = createWorkspace({
  controller,
  isSample: () => sample,
  onStartOver: () => loadSample(),
  onRulesChanged: () => renderThresholds(),
});

// A run was loaded or produced: show the workspace from its first record.
function showRun({ isSample = false } = {}) {
  sample = isSample;
  workspace.reset();
  renderThresholds();
  el('save-run').disabled = false;
  el('own-guide').open = false;
  el('resume-status').textContent = '';
  el('import-run').value = '';
  el('saved-runs').value = '';
  el('save-status').textContent = 'Resume in this browser or reopen the phone download on another computer.';
  el('guide-name').focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: 'instant' });
}

// ---------- input plumbing ----------

function setGuide(text, newFormat, note = '') {
  el('guide-text').value = text;
  format = newFormat;
  el('file-note').textContent = note;
}

async function loadSample() {
  const button = el('load-demo');
  try {
    const response = await fetch('./fixtures/demo-run.json');
    if (!response.ok) throw new Error(`the sample file answered ${response.status}`);
    const result = controller.importRun(await response.json());
    if (!result.ok) throw new Error(result.error);
    showRun({ isSample: true });
  } catch (err) {
    button.insertAdjacentElement('afterend', Object.assign(document.createElement('p'), {
      className: 'form-error',
      textContent: `The sample could not be loaded: ${err.message}. Reload the page to try again.`,
    }));
  }
}

el('open-own').addEventListener('click', () => {
  const panel = el('own-guide');
  panel.open = true;
  panel.querySelector('summary').focus({ preventScroll: true });
  panel.scrollIntoView({ block: 'start' });
});

el('load-demo').addEventListener('click', loadSample);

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
          width: item.width,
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
  el('run-status').textContent = 'The AI is reading…';
  el('run').disabled = true;
  try {
    const result = await controller.runPipeline({
      text: el('guide-text').value,
      format,
      provider,
      onProgress: ({ chunkIndex, chunkCount }) => {
        el('run-status').textContent = `The AI is reading… entry ${chunkIndex} of ${chunkCount}`;
      },
    });
    const hint = providerKind() === 'ollama'
      ? ' Is Ollama running on this computer?'
      : ' Check your key and your internet connection.';
    if (!result.ok) {
      const notAnswering = result.error.startsWith('the AI is not answering');
      el('run-status').textContent = `The guide could not be read: ${result.error}.${notAnswering ? hint : ''}`;
      return;
    }
    showRun();
    el('run-status').textContent = result.stopped
      ? `Stopped after entry ${result.stopped.read} of ${result.stopped.of}: the AI stopped answering (${result.stopped.reason}).${hint} What it read is at the top of the page.`
      : 'Done. The results are at the top of the page.';
  } catch (err) {
    el('run-status').textContent = `Something went wrong while reading: ${err.message}`;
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
  el('save-status').textContent = result.ok ? 'Saved in this browser on this computer.' : result.error;
  refreshRunList();
});

el('import-run').addEventListener('change', async () => {
  const file = el('import-run').files[0];
  if (!file) return;
  el('import-run').value = '';
  try {
    const result = controller.importRun(JSON.parse(await file.text()));
    if (result.ok) showRun();
    else el('resume-status').textContent = `That file is ${result.error}.`;
  } catch (err) {
    el('resume-status').textContent = `That file could not be opened: ${err.message}`;
  }
});

el('saved-runs').addEventListener('change', () => {
  const key = el('saved-runs').value;
  if (!key) return;
  const stored = loadRun(key);
  if (!stored.ok) {
    el('resume-status').textContent = stored.error;
    return;
  }
  const result = controller.importRun(stored.data);
  if (result.ok) showRun();
  else el('resume-status').textContent = result.error;
});

// ---------- thresholds ----------

function renderThresholds() {
  const grid = el('thresholds-grid');
  const config = state().config.thresholds;
  grid.replaceChildren();
  grid.append(cell(''), cellHead('May file on its own at or above'), cellHead('Set aside for you below'));
  for (const type of ['default', ...ENTITY_TYPES]) {
    grid.append(cell(type === 'default' ? 'All kinds' : typeWord(type)));
    for (const key of ['autoAccept', 'hold']) {
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.max = '1';
      input.step = '0.05';
      input.dataset.type = type;
      input.dataset.key = key;
      input.setAttribute('aria-label', `${type === 'default' ? 'All kinds' : typeWord(type)}: ${key === 'autoAccept' ? 'may file on its own at or above' : 'set aside below'}`);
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
  controller.setThresholds(config);
  workspace.render();
  renderThresholds();
});

refreshRunList();
renderThresholds();
workspace.render();
