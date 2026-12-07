// Confidence routing. Thresholds are configurable per entity type
// (docs/design.md); flags that demand human eyes (QC suspect, merged
// duplicate, preserved conflict, a value not found in the source text) can
// demote a record but never promote one.

export const DEFAULT_THRESHOLDS = Object.freeze({
  autoAccept: 0.8,
  hold: 0.4,
});

export function routeByConfidence(confidence, thresholds = DEFAULT_THRESHOLDS) {
  if (confidence >= thresholds.autoAccept) return 'auto-accepted';
  if (confidence < thresholds.hold) return 'held';
  return 'in-review';
}

// Config shape: {default: {autoAccept, hold}, [entityType]: {autoAccept, hold}}
export function thresholdsForType(config, type) {
  if (!config) return DEFAULT_THRESHOLDS;
  return config[type] ?? config.default ?? DEFAULT_THRESHOLDS;
}

// The routing authority for a finished record (entity or relationship).
// Returns {status, reason, flags}. `reason` is the engineer-facing sentence
// (Studio, logs); `flags` is the same decision as data — [{code, ...}] — so a
// view can say it in its audience's words without parsing prose.
//
// Flag codes: confident · low-confidence · mid-confidence · qc-suspect {note}
// · merged {count} · conflict {fields} · not-in-source {fields}
// · cut-short {field, rest, suggestion} · unchecked
// · review-everything
//
// options.reviewEverything: the person has chosen to rule on every record
// themselves; nothing auto-accepts while it is on.
// options.requireCheck: an entity with no QC verdict never auto-accepts (the
// controller always sets this; it is an option so the pure confidence rules
// stay testable on bare records).
export function routeRecord(record, config, options = {}) {
  const t = thresholdsForType(config, record.type);
  const base = routeByConfidence(record.confidence, t);

  if (base === 'held') {
    return {
      status: 'held',
      reason: `confidence ${record.confidence} below hold threshold ${t.hold}`,
      flags: [{ code: 'low-confidence', confidence: record.confidence, threshold: t.hold }],
    };
  }

  const demotions = [];
  const flags = [];
  if (record.qc?.verdict === 'suspect') {
    demotions.push(`QC suspect: ${record.qc.reason || 'unspecified'}`);
    flags.push({ code: 'qc-suspect', note: record.qc.reason || '' });
  }
  if (record.mergedFrom?.length) {
    demotions.push(`merged duplicate (${record.mergedFrom.length + 1} records)`);
    flags.push({ code: 'merged', count: record.mergedFrom.length + 1 });
  }
  if (record.conflicts && Object.keys(record.conflicts).length > 0) {
    demotions.push(`conflicting values for ${Object.keys(record.conflicts).join(', ')}`);
    flags.push({ code: 'conflict', fields: Object.keys(record.conflicts) });
  }
  // An entity the QC stage was asked to check but gave no verdict on (the
  // stage failed, or skipped it) has not passed a check — it cannot be
  // accepted on confidence alone.
  if (options.requireCheck && !record.kind && !record.qc) {
    demotions.push('no QC verdict');
    flags.push({ code: 'unchecked' });
  }
  if (record.grounding?.ungrounded?.length) {
    demotions.push(`not found in the source text: ${record.grounding.ungrounded.join(', ')}`);
    flags.push({ code: 'not-in-source', fields: [...record.grounding.ungrounded] });
  }

  if (record.grounding?.cutShort) {
    demotions.push(`${record.grounding.cutShort.field} may be cut short: the source line continues`);
    flags.push({ code: 'cut-short', ...record.grounding.cutShort });
  }

  if (demotions.length > 0) {
    return { status: 'in-review', reason: demotions.join('; '), flags };
  }

  if (base === 'auto-accepted') {
    if (options.reviewEverything) {
      return {
        status: 'in-review',
        reason: 'review-everything is on: no record is accepted without a person',
        flags: [{ code: 'review-everything' }],
      };
    }
    return {
      status: 'auto-accepted',
      reason: `confidence ${record.confidence} ≥ auto-accept threshold ${t.autoAccept}`,
      flags: [{ code: 'confident', confidence: record.confidence, threshold: t.autoAccept }],
    };
  }
  return {
    status: 'in-review',
    reason: `confidence ${record.confidence} between hold ${t.hold} and auto-accept ${t.autoAccept}`,
    flags: [{ code: 'mid-confidence', confidence: record.confidence, threshold: t.autoAccept }],
  };
}
