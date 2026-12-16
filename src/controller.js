// The mutation boundary. Views and the Studio submit commands here; the
// controller routes them into the core and holds the run state. It sequences
// the crew and applies decisions but contains no domain rules — those live
// in src/core. Review-queue decisions are commands: the click IS the event
// the pipeline acts on.

import { recordDays } from './core/days.js';
import { looksLikeHeading } from './core/heading.js';
import { parseGuide } from './core/parse.js';
import { chunkSource } from './core/chunk.js';
import { classifyChunk } from './core/classify.js';
import { extractFromChunk } from './core/extract.js';
import { relateChunk } from './core/relate.js';
import { qcChunk } from './core/qc.js';
import { normalizeEntity } from './core/normalize.js';
import { dedupeEntities, dedupeRelationships } from './core/dedupe.js';
import { parseCSVRows, rowsToGuideText } from './core/csv.js';
import { routeRecord, DEFAULT_THRESHOLDS } from './core/route.js';
import { buildQueue } from './core/queue.js';
import { validateEntity } from './core/schema.js';
import { groundEntity, markPassages, sourcePassages, locate } from './core/ground.js';
import { graphView } from './core/graph.js';
import { buildRunOfShow, runOfShowToCSV } from './core/run-of-show.js';
import { buildCoverage } from './core/coverage.js';
import { readEvent, validEvent, isCalendarDate } from './core/event-date.js';
import { readManifest, decideArrival, validArrivals, arrivalsView, rematchArrivals } from './core/manifest.js';
import { readInventory, decideInventory, validInventory, inventoryView } from './core/inventory.js';

// A run stops when the AI fails this many calls in a row. By then it is
// not answering (not running, wrong key, no connection), and every later
// entry would only add another failure. One stray failure does not count.
const MAX_FAILED_CALLS_IN_A_ROW = 3;

// Wraps a provider to count answers and failures in a row.
function watchProvider(provider) {
  const watch = { failedInARow: 0, answered: 0, lastError: '' };
  const watched = {
    ...provider,
    async chat(messages) {
      try {
        const answer = await provider.chat(messages);
        watch.failedInARow = 0;
        watch.answered++;
        return answer;
      } catch (err) {
        watch.failedInARow++;
        watch.lastError = err.message;
        throw err;
      }
    },
  };
  return { watched, watch };
}

// A saved run that stopped partway keeps saying so when it is opened.
function validStopped(value) {
  if (!value || typeof value !== 'object') return null;
  const { read, of, reason } = value;
  if (!Number.isInteger(read) || !Number.isInteger(of) || read < 1 || read >= of) return null;
  return { read, of, reason: typeof reason === 'string' ? reason : '' };
}

function emptyState() {
  return {
    source: null,
    event: { date: null, setBy: null },
    arrivals: null, // {fileName, rows} once a flight manifest is added
    inventory: null, // {fileName, rows} once an inventory list is added
    chunks: [],
    stopped: null, // {read, of, reason} when the AI stopped answering partway
    entities: [],
    relationships: [],
    issues: [],
    corrections: [],
    queue: [],
    config: { thresholds: { default: { ...DEFAULT_THRESHOLDS } }, reviewEverything: false },
  };
}

export function createController({ now = () => new Date().toISOString() } = {}) {
  let state = emptyState();
  const yearNow = () => Number(String(now()).slice(0, 4));

  function findRecord(recordId) {
    return (
      state.entities.find((e) => e.id === recordId) ??
      state.relationships.find((r) => r.id === recordId)
    );
  }

  // Routing pass: recompute status + reason for every record a human has
  // not yet decided. Human decisions are never overridden by thresholds.
  // Entities are grounded first (deterministic): a value that cannot be
  // found in the record's source passages demotes it to review.
  // The guide's people a traveler can be matched to: anyone a person has
  // not held back.
  const guidePeople = () =>
    state.entities
      .filter((e) => e.type === 'Person' && !(e.status === 'held' && e.decision))
      .map((e) => ({ id: e.id, name: e.fields.name }));

  // The guide's people changed, so arrivals nobody has ruled on are matched
  // again: a traveler is never left linked to, or cut off from, a person
  // because of the order things were done in.
  function rematch() {
    state.arrivals = rematchArrivals(state.arrivals, guidePeople());
  }

  function routeAll() {
    const options = { reviewEverything: state.config.reviewEverything === true, requireCheck: true };
    for (const entity of state.entities) {
      if (!entity.decision) entity.grounding = groundEntity(entity, state.chunks);
    }
    for (const record of [...state.entities, ...state.relationships]) {
      if (record.decision) continue;
      const { status, reason, flags } = routeRecord(record, state.config.thresholds, options);
      record.status = status;
      record.routeReason = reason;
      record.routeFlags = flags;
    }
    state.queue = buildQueue(state);
  }

  return {
    // Command: run the pipeline on a pasted guide. format: 'text' (default)
    // or 'csv'. XLSX is converted to rows at the view boundary.
    // Returns {ok: true}, or {ok: true, stopped: {read, of, reason}} when
    // the AI stopped answering partway (what was read is kept), or
    // {ok: false, error} when the guide is empty or the AI never answered.
    async runPipeline({ text, format = 'text', provider: given, onProgress }) {
      const guideText = format === 'csv' ? rowsToGuideText(parseCSVRows(text)) : text;

      let source;
      try {
        source = parseGuide(guideText);
      } catch (err) {
        return { ok: false, error: err.message };
      }

      const allChunks = chunkSource(source);
      const { watched: provider, watch } = watchProvider(given);
      let streakFrom = null; // index of the entry where the failures in a row began
      let unreadFrom = null; // index of the first entry not kept
      // After each step: note where a run of failures began, and whether it
      // is long enough to stop. The entry where it began is not kept.
      const aiDown = (index) => {
        if (watch.failedInARow === 0) streakFrom = null;
        else streakFrom ??= index;
        if (watch.failedInARow < MAX_FAILED_CALLS_IN_A_ROW) return false;
        unreadFrom = streakFrom;
        return true;
      };
      const allEntities = [];
      const allRelationships = [];
      const issues = [];

      for (const [index, chunk] of allChunks.entries()) {
        onProgress?.({ chunkIndex: index + 1, chunkCount: allChunks.length });
        // classify — a failed classification never discards content: the
        // chunk is treated as extractable and the failure is an issue.
        const classified = await classifyChunk(chunk, { provider });
        chunk.stageTrace.push(classified.trace);
        issues.push(...classified.issues);
        chunk.classification = classified.classification?.label ?? null;
        if (aiDown(index)) break;
        if (chunk.classification === 'header' && looksLikeHeading(chunk.text)) continue;

        const extracted = await extractFromChunk(chunk, { provider });
        chunk.stageTrace.push(extracted.trace);
        issues.push(...extracted.issues);
        if (aiDown(index)) break;
        const entities = extracted.entities;
        if (entities.length === 0) continue;

        const related = await relateChunk(chunk, entities, { provider });
        chunk.stageTrace.push(related.trace);
        issues.push(...related.issues);
        if (aiDown(index)) break;

        const checked = await qcChunk(chunk, entities, { provider });
        chunk.stageTrace.push(checked.trace);
        issues.push(...checked.issues);
        if (aiDown(index)) break;
        for (const verdict of checked.verdicts) {
          const entity = entities.find((e) => e.id === verdict.entityId);
          if (!entity) continue;
          entity.qc =
            verdict.verdict === 'suspect'
              ? { verdict: 'suspect', reason: verdict.reason ?? '' }
              : { verdict: 'confirmed' };
        }

        allEntities.push(...entities);
        allRelationships.push(...related.relationships);
      }

      // The AI never answered, or stopped before finishing one entry:
      // nothing is worth keeping, and what was there before stays.
      if ((watch.answered === 0 && watch.failedInARow > 0) || unreadFrom === 0) {
        return { ok: false, error: `the AI is not answering (${watch.lastError})` };
      }
      // It stopped partway: keep the entries it finished, say where it stopped.
      const stopped = unreadFrom === null
        ? null
        : { read: unreadFrom, of: allChunks.length, reason: watch.lastError };
      const chunks = stopped ? allChunks.slice(0, unreadFrom) : allChunks;
      const kept = new Set(chunks.map((c) => c.id));
      const keptEntities = allEntities.filter((e) => kept.has(e.provenance.chunkId));
      const keptIds = new Set(keptEntities.map((e) => e.id));
      const keptRelationships = allRelationships.filter((r) => keptIds.has(r.from) && keptIds.has(r.to));

      // deterministic tail: normalize → dedupe → route
      const normalized = keptEntities.map(normalizeEntity);
      const { entities, idMap } = dedupeEntities(normalized);
      const { relationships } = dedupeRelationships(keptRelationships, idMap);

      state = {
        ...emptyState(), config: state.config, source, chunks, entities, relationships, stopped,
        issues: issues.filter((issue) => kept.has(issue.chunkId)),
      };
      state.event = readEvent(state, yearNow());
      routeAll();
      return stopped ? { ok: true, stopped } : { ok: true };
    },

    // Command: accept a record as-is.
    approveRecord(recordId) {
      const record = findRecord(recordId);
      if (!record) return { ok: false, error: `no record ${recordId}` };
      record.status = 'accepted';
      record.decision = { decision: 'approved', decidedAt: now() };
      state.queue = buildQueue(state);
      return { ok: true };
    },

    // Command: fix a record's fields. The originals are kept, and every
    // changed field becomes a CorrectionExample (schema per design.md;
    // the few-shot loop that consumes them is ticket 003).
    correctRecord(recordId, fieldPatch) {
      const record = state.entities.find((e) => e.id === recordId);
      if (!record) return { ok: false, error: `no entity ${recordId}` };

      const proposedFields = { ...record.fields, ...fieldPatch };
      const proposed = { ...record, status: 'corrected', fields: proposedFields };
      const result = validateEntity(proposed);
      if (!result.ok) return { ok: false, errors: result.errors };

      for (const [field, userValue] of Object.entries(fieldPatch)) {
        const aiValue = record.fields[field] ?? null;
        if (aiValue === userValue) continue;
        state.corrections.push({
          recordId,
          field,
          aiValue,
          userValue,
          correctionType: aiValue === null ? 'add' : 'edit',
          sourceId: record.provenance.sourceId,
          promptVersion: record.promptVersion,
          decidedAt: now(),
        });
      }

      record.originalFields ??= { ...record.fields };
      record.fields = proposedFields;
      record.status = 'corrected';
      record.decision = { decision: 'corrected', decidedAt: now() };
      state.queue = buildQueue(state);
      rematch();
      return { ok: true };
    },

    // Command: park a record.
    holdRecord(recordId) {
      const record = findRecord(recordId);
      if (!record) return { ok: false, error: `no record ${recordId}` };
      record.status = 'held';
      record.decision = { decision: 'held', decidedAt: now() };
      state.queue = buildQueue(state);
      rematch();
      return { ok: true };
    },

    // Command: add a record the crew missed. It is drafted by a person, so
    // it enters as their decision ('added'), tied to the guide passage it
    // belongs to. Validated against the same schema as any drafted record.
    addRecord({ type, fields, chunkId } = {}) {
      const chunk = state.chunks.find((c) => c.id === chunkId);
      if (!chunk) return { ok: false, error: `no passage ${chunkId}` };
      const clean = {};
      for (const [key, value] of Object.entries(fields ?? {})) {
        if (typeof value === 'string' && value.trim().length > 0) clean[key] = value.trim();
      }
      let n = 1;
      while (findRecord(`${chunkId}-h${n}`)) n++;
      const record = {
        id: `${chunkId}-h${n}`,
        type,
        fields: clean,
        provenance: { sourceId: chunk.sourceId, chunkId, originalSourceText: chunk.text },
        confidence: 1,
        promptVersion: 'human',
        status: 'accepted',
        decision: { decision: 'added', decidedAt: now() },
      };
      const result = validateEntity(record);
      if (!result.ok) return { ok: false, errors: result.errors };
      state.entities.push(record);
      state.queue = buildQueue(state);
      rematch();
      return { ok: true, recordId: record.id };
    },

    // Command: take back a decision. The record returns to how the crew
    // drafted it (a correction is undone, and its CorrectionExamples with
    // it) and is routed again — so a slip of the hand is never permanent.
    reopenRecord(recordId) {
      const record = findRecord(recordId);
      if (!record) return { ok: false, error: `no record ${recordId}` };
      if (!record.decision) return { ok: false, error: `record ${recordId} has no decision to take back` };
      if (record.promptVersion === 'human') {
        // taking back an addition removes the record a person added
        state.entities = state.entities.filter((e) => e.id !== recordId);
        state.corrections = state.corrections.filter((c) => c.recordId !== recordId);
        state.queue = buildQueue(state);
        rematch();
        return { ok: true };
      }
      if (record.originalFields) {
        record.fields = record.originalFields;
        delete record.originalFields;
        state.corrections = state.corrections.filter((c) => c.recordId !== recordId);
      }
      delete record.decision;
      routeAll();
      rematch();
      return { ok: true };
    },

    // Command: choose whether the crew may accept anything on its own. With
    // review-everything on, every undecided record waits for a person.
    setReviewEverything(on) {
      if (typeof on !== 'boolean') return { ok: false, error: 'reviewEverything must be true or false' };
      state.config.reviewEverything = on;
      routeAll();
      return { ok: true };
    },

    // Command: change routing thresholds; undecided records re-route.
    setThresholds(thresholds) {
      if (typeof thresholds !== 'object' || thresholds === null) {
        return { ok: false, error: 'thresholds must be an object' };
      }
      state.config = { ...state.config, thresholds: structuredClone(thresholds) };
      routeAll();
      return { ok: true };
    },

    // Command: a person sets the event's day ('YYYY-MM-DD'), or clears it
    // with an empty value. Their word replaces what was read from the guide.
    setEventDate(date) {
      if (state.source === null) return { ok: false, error: 'no guide is loaded' };
      if (date === '' || date === null || date === undefined) {
        state.event = { date: null, setBy: 'person' };
        return { ok: true };
      }
      if (!isCalendarDate(date)) return { ok: false, error: 'that is not a calendar date' };
      state.event = { date, setBy: 'person' };
      return { ok: true };
    },

    // Command: add a flight manifest (CSV text) to the loaded guide. Read by
    // rule, not by AI. Travelers are matched to the guide's people, leaving
    // out anyone a person held back. Adding another replaces the first.
    addManifest({ text, fileName } = {}) {
      if (state.source === null) return { ok: false, error: 'no guide is loaded' };
      const people = guidePeople();
      const eventYear = Number(String(state.event.date ?? '').slice(0, 4)) || yearNow();
      const result = readManifest(text, { people, eventYear, fileName });
      if (!result.ok) return result;
      state.arrivals = result.arrivals;
      return { ok: true, count: result.arrivals.rows.length };
    },

    // Command: a person rules on one arrival. action: approve | same |
    // different | fix (with patch) | hold | reopen.
    decideArrival(arrivalId, action, patch) {
      const index = state.arrivals?.rows.findIndex((row) => row.id === arrivalId) ?? -1;
      if (index < 0) return { ok: false, error: `no arrival ${arrivalId}` };
      const next = decideArrival(state.arrivals.rows[index], action, { patch, now: now() });
      if (next.error) return { ok: false, error: next.error };
      state.arrivals.rows[index] = next;
      // a decision taken back is matched against the guide as it is now,
      // not as it was when the manifest was added
      rematch();
      return { ok: true };
    },

    // Command: take the manifest off the guide.
    removeManifest() {
      state.arrivals = null;
      return { ok: true };
    },

    // Query: the arrivals in day and time order, each with its standing and
    // the guide person it is linked to. {fileName, rows, counts}.
    getArrivals() {
      // a person you held back is not on the phone, so the link shows as broken
      const people = new Map(guidePeople().map((person) => [person.id, { name: person.name }]));
      return arrivalsView(state.arrivals, people);
    },

    // Command: add an inventory list (CSV text) to the loaded guide: what
    // is being delivered, how many, and what happens to it afterwards. Read
    // by rule, not by AI. Adding another replaces the first.
    addInventory({ text, fileName } = {}) {
      if (state.source === null) return { ok: false, error: 'no guide is loaded' };
      const eventYear = Number(String(state.event.date ?? '').slice(0, 4)) || yearNow();
      const result = readInventory(text, { eventYear, fileName });
      if (!result.ok) return result;
      state.inventory = result.inventory;
      return { ok: true, count: result.inventory.rows.length };
    },

    // Command: a person rules on one inventory line. action: approve | fix
    // (with patch) | hold | reopen.
    decideInventory(lineId, action, patch) {
      const index = state.inventory?.rows.findIndex((row) => row.id === lineId) ?? -1;
      if (index < 0) return { ok: false, error: `no inventory line ${lineId}` };
      const next = decideInventory(state.inventory.rows[index], action, { patch, now: now() });
      if (next.error) return { ok: false, error: next.error };
      state.inventory.rows[index] = next;
      return { ok: true };
    },

    // Command: take the inventory list off the guide.
    removeInventory() {
      state.inventory = null;
      return { ok: true };
    },

    // Query: the inventory lines in delivery order, each with its standing.
    // {fileName, rows, counts}.
    getInventory() {
      return inventoryView(state.inventory);
    },

    // Command: load a previously exported run.
    importRun(data) {
      if (
        typeof data !== 'object' ||
        data === null ||
        typeof data?.source?.text !== 'string' ||
        !Array.isArray(data.entities) ||
        !Array.isArray(data.relationships) ||
        !Array.isArray(data.chunks)
      ) {
        return { ok: false, error: 'not a valid exported run' };
      }
      state = {
        ...emptyState(),
        source: data.source,
        chunks: data.chunks,
        entities: data.entities,
        relationships: data.relationships,
        issues: data.issues ?? [],
        corrections: data.corrections ?? [],
        stopped: validStopped(data.stopped),
        config: { ...emptyState().config, ...(data.config ?? {}) },
      };
      // A run saved before the event date existed has none: read it from the
      // guide, as a fresh run would. The year falls back to when it was saved.
      const savedYear = Number(String(data.savedAt ?? '').slice(0, 4)) || yearNow();
      state.event = validEvent(data.event) ?? readEvent(state, savedYear);
      state.arrivals = validArrivals(data.arrivals);
      state.inventory = validInventory(data.inventory);
      // Routes are derived, never trusted from the file: undecided records
      // are routed again under today's rules; human decisions are kept.
      routeAll();
      rematch();
      return { ok: true };
    },

    // Query: a serializable snapshot of the whole run for storage.
    exportRun() {
      // A complete run is saved exactly as before; only a run that stopped
      // partway carries the "stopped" note.
      // A guide that runs over several days also carries the day of each
      // session and time, for the phone app. It is worked out again from
      // the guide every time, never read back from a file.
      const { queue, stopped, ...rest } = structuredClone(state);
      const days = recordDays(state);
      return {
        version: 1,
        savedAt: now(),
        ...rest,
        ...(stopped ? { stopped } : {}),
        ...(Object.keys(days).length ? { days } : {}),
      };
    },

    // Query: which records are in the graph, waiting on a person, or out —
    // and who put them there. {standing: {[id]: {...}}, counts}.
    getGraph() {
      return graphView(state);
    },

    // Query: the graph read back as a schedule. {rows, others}.
    getRunOfShow() {
      return buildRunOfShow(state);
    },

    // Query: the run of show as CSV text.
    getRunOfShowCSV() {
      return runOfShowToCSV(buildRunOfShow(state));
    },

    // Query: the guide passage by passage, with the records drafted from each.
    getCoverage() {
      return buildCoverage(state);
    },

    // Query: the guide passages a record came from, with the spans where its
    // values (or, for a relationship, its two ends) appear.
    getRecordSources(recordId) {
      const record = findRecord(recordId);
      if (!record) return [];
      if (!record.kind) return markPassages(record, state.chunks);
      return sourcePassages(record, state.chunks).map((passage) => {
        const marks = [];
        for (const [field, endId] of [['from', record.from], ['to', record.to]]) {
          const end = state.entities.find((e) => e.id === endId);
          const span = end && locate(Object.values(end.fields)[0], passage.text);
          if (span) marks.push({ field, ...span });
        }
        return { ...passage, marks };
      });
    },

    // Query: snapshot of current state. Deep-copied so views cannot reach
    // back into core state (the explicit mutation boundary).
    getState() {
      return structuredClone(state);
    },
  };
}
