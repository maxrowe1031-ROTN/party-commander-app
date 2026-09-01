// The mutation boundary. Views and the Studio submit commands here; the
// controller routes them into the core and holds the run state. It sequences
// the crew and applies decisions but contains no domain rules — those live
// in src/core. Review-queue decisions are commands: the click IS the event
// the pipeline acts on.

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

function emptyState() {
  return {
    source: null,
    chunks: [],
    entities: [],
    relationships: [],
    issues: [],
    corrections: [],
    queue: [],
    config: { thresholds: { default: { ...DEFAULT_THRESHOLDS } } },
  };
}

export function createController({ now = () => new Date().toISOString() } = {}) {
  let state = emptyState();

  function findRecord(recordId) {
    return (
      state.entities.find((e) => e.id === recordId) ??
      state.relationships.find((r) => r.id === recordId)
    );
  }

  // Routing pass: recompute status + reason for every record a human has
  // not yet decided. Human decisions are never overridden by thresholds.
  function routeAll() {
    for (const record of [...state.entities, ...state.relationships]) {
      if (record.decision) continue;
      const { status, reason } = routeRecord(record, state.config.thresholds);
      record.status = status;
      record.routeReason = reason;
    }
    state.queue = buildQueue(state);
  }

  return {
    // Command: run the pipeline on a pasted guide. format: 'text' (default)
    // or 'csv'. XLSX is converted to rows at the view boundary.
    async runPipeline({ text, format = 'text', provider, onProgress }) {
      const guideText = format === 'csv' ? rowsToGuideText(parseCSVRows(text)) : text;

      let source;
      try {
        source = parseGuide(guideText);
      } catch (err) {
        return { ok: false, error: err.message };
      }

      const chunks = chunkSource(source);
      const allEntities = [];
      const allRelationships = [];
      const issues = [];

      let chunkIndex = 0;
      for (const chunk of chunks) {
        chunkIndex++;
        onProgress?.({ chunkIndex, chunkCount: chunks.length });
        // classify — a failed classification never discards content: the
        // chunk is treated as extractable and the failure is an issue.
        const classified = await classifyChunk(chunk, { provider });
        chunk.stageTrace.push(classified.trace);
        issues.push(...classified.issues);
        chunk.classification = classified.classification?.label ?? null;
        if (chunk.classification === 'header') continue;

        const extracted = await extractFromChunk(chunk, { provider });
        chunk.stageTrace.push(extracted.trace);
        issues.push(...extracted.issues);
        const entities = extracted.entities;
        if (entities.length === 0) continue;

        const related = await relateChunk(chunk, entities, { provider });
        chunk.stageTrace.push(related.trace);
        issues.push(...related.issues);

        const checked = await qcChunk(chunk, entities, { provider });
        chunk.stageTrace.push(checked.trace);
        issues.push(...checked.issues);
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

      // deterministic tail: normalize → dedupe → route
      const normalized = allEntities.map(normalizeEntity);
      const { entities, idMap } = dedupeEntities(normalized);
      const { relationships } = dedupeRelationships(allRelationships, idMap);

      state = { ...emptyState(), config: state.config, source, chunks, entities, relationships, issues };
      routeAll();
      return { ok: true };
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
      return { ok: true };
    },

    // Command: park a record.
    holdRecord(recordId) {
      const record = findRecord(recordId);
      if (!record) return { ok: false, error: `no record ${recordId}` };
      record.status = 'held';
      record.decision = { decision: 'held', decidedAt: now() };
      state.queue = buildQueue(state);
      return { ok: true };
    },

    // Command: change routing thresholds; undecided records re-route.
    setThresholds(thresholds) {
      if (typeof thresholds !== 'object' || thresholds === null) {
        return { ok: false, error: 'thresholds must be an object' };
      }
      state.config.thresholds = structuredClone(thresholds);
      routeAll();
      return { ok: true };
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
        config: data.config ?? emptyState().config,
      };
      state.queue = buildQueue(state);
      return { ok: true };
    },

    // Query: a serializable snapshot of the whole run for storage.
    exportRun() {
      const { queue, ...rest } = structuredClone(state);
      return { version: 1, savedAt: now(), ...rest };
    },

    // Query: snapshot of current state. Deep-copied so views cannot reach
    // back into core state (the explicit mutation boundary).
    getState() {
      return structuredClone(state);
    },
  };
}
