// Confidence routing. Thresholds are configurable per entity type
// (docs/design.md); flags that demand human eyes (QC suspect, merged
// duplicate, preserved conflict) can demote a record but never promote one.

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
// Returns {status, reason}; reason is what the queue shows the human.
export function routeRecord(record, config) {
  const t = thresholdsForType(config, record.type);
  const base = routeByConfidence(record.confidence, t);

  if (base === 'held') {
    return {
      status: 'held',
      reason: `confidence ${record.confidence} below hold threshold ${t.hold}`,
    };
  }

  const demotions = [];
  if (record.qc?.verdict === 'suspect') {
    demotions.push(`QC suspect: ${record.qc.reason || 'unspecified'}`);
  }
  if (record.mergedFrom?.length) {
    demotions.push(`merged duplicate (${record.mergedFrom.length + 1} records)`);
  }
  if (record.conflicts && Object.keys(record.conflicts).length > 0) {
    demotions.push(`conflicting values for ${Object.keys(record.conflicts).join(', ')}`);
  }

  if (demotions.length > 0) {
    return { status: 'in-review', reason: demotions.join('; ') };
  }

  if (base === 'auto-accepted') {
    return {
      status: 'auto-accepted',
      reason: `confidence ${record.confidence} ≥ auto-accept threshold ${t.autoAccept}`,
    };
  }
  return {
    status: 'in-review',
    reason: `confidence ${record.confidence} between hold ${t.hold} and auto-accept ${t.autoAccept}`,
  };
}
