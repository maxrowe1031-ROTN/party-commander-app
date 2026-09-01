// View-layer persistence: stored runs live in localStorage (design.md).
// The core stays storage-agnostic — this module only moves exported runs
// in and out; it never touches record state.

const INDEX_KEY = 'party-commander:runs';

function readIndex() {
  try {
    return JSON.parse(localStorage.getItem(INDEX_KEY)) ?? [];
  } catch {
    return [];
  }
}

export function listRuns() {
  return readIndex();
}

export function saveRun(exported) {
  const key = `party-commander:run:${exported.source.sourceId}:${exported.savedAt}`;
  const label = `${exported.source.sourceId} · ${exported.savedAt.slice(0, 16).replace('T', ' ')}`;
  try {
    localStorage.setItem(key, JSON.stringify(exported));
    const index = readIndex().filter((r) => r.key !== key);
    index.unshift({ key, label });
    localStorage.setItem(INDEX_KEY, JSON.stringify(index.slice(0, 20)));
    return { ok: true, key };
  } catch (err) {
    return { ok: false, error: `could not save run: ${err.message}` };
  }
}

export function loadRun(key) {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    return data ? { ok: true, data } : { ok: false, error: 'run not found' };
  } catch (err) {
    return { ok: false, error: `could not load run: ${err.message}` };
  }
}
