// Deterministic dedupe stage. Design commitments (docs/design.md):
// duplicates and conflicts always route to review; conflicting values are
// preserved, not overwritten. Merging never drops provenance or
// relationships — losing records are remembered in mergedFrom, and
// relationship endpoints are remapped through the idMap.

import { REQUIRED_FIELD_BY_TYPE } from './schema.js';

const HONORIFICS = /^(dr|prof|professor|mr|mrs|ms|mx)\.?\s+/i;

// Deterministic identity key: type + normalized key field. Honorifics are
// stripped for Persons so "Dr. Alicia Fontaine" and "Alicia Fontaine" meet.
function identityKey(entity) {
  const keyField = REQUIRED_FIELD_BY_TYPE[entity.type];
  let value = String(entity.fields[keyField] ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (entity.type === 'Person') {
    value = value.replace(HONORIFICS, '');
  }
  return `${entity.type}::${value}`;
}

function mergeGroup(group) {
  const [survivor, ...rest] = group;
  const merged = {
    ...survivor,
    fields: { ...survivor.fields },
    confidence: Math.max(...group.map((e) => e.confidence)),
    mergedFrom: rest.map((e) => e.id),
    // where each merged duplicate came from, so the reviewer can see every
    // passage that produced this record, not just the survivor's
    mergedSources: rest.map((e) => ({
      id: e.id,
      chunkId: e.provenance?.chunkId,
      originalSourceText: e.provenance?.originalSourceText,
    })),
    status: 'in-review',
  };

  const conflicts = {};
  for (const other of rest) {
    for (const [key, value] of Object.entries(other.fields)) {
      if (!(key in merged.fields)) {
        merged.fields[key] = value;
      } else if (merged.fields[key] !== value) {
        conflicts[key] ??= [];
        if (!conflicts[key].includes(value)) conflicts[key].push(value);
      }
    }
  }
  if (Object.keys(conflicts).length > 0) merged.conflicts = conflicts;
  return merged;
}

export function dedupeEntities(entityList) {
  const groups = new Map();
  for (const entity of entityList) {
    const key = identityKey(entity);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entity);
  }

  const entities = [];
  const idMap = new Map();
  for (const group of groups.values()) {
    if (group.length === 1) {
      entities.push(group[0]);
      continue;
    }
    const merged = mergeGroup(group);
    entities.push(merged);
    for (const id of merged.mergedFrom) idMap.set(id, merged.id);
  }

  return { entities, idMap };
}

export function dedupeRelationships(relationshipList, idMap) {
  const remapped = relationshipList
    .map((rel) => ({
      ...rel,
      from: idMap.get(rel.from) ?? rel.from,
      to: idMap.get(rel.to) ?? rel.to,
    }))
    .filter((rel) => rel.from !== rel.to);

  const groups = new Map();
  for (const rel of remapped) {
    const key = `${rel.kind}::${rel.from}::${rel.to}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(rel);
  }

  const relationships = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      relationships.push(group[0]);
      continue;
    }
    const best = group.reduce((a, b) => (b.confidence > a.confidence ? b : a));
    relationships.push({
      ...best,
      id: group[0].id,
      mergedFrom: group.filter((r) => r !== best).map((r) => r.id),
    });
  }

  return { relationships };
}
