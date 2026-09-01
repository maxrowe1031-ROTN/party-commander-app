// Data contracts for Party Commander (see docs/design.md "Data contracts").
// Validation is hand-rolled per decision ticket 006: errors are structured
// {path, message} pairs so repair prompts can quote exactly what failed.

export const ENTITY_TYPES = Object.freeze([
  'Session',
  'Person',
  'Location',
  'Organization',
  'TimeSlot',
]);

export const ENTITY_STATUSES = Object.freeze([
  'auto-accepted',
  'in-review',
  'held',
  'accepted',
  'corrected',
]);

// The one field each type cannot exist without; everything else in fields{}
// is free-form until later phases tighten the per-type schemas.
export const REQUIRED_FIELD_BY_TYPE = Object.freeze({
  Session: 'title',
  Person: 'name',
  Location: 'name',
  Organization: 'name',
  TimeSlot: 'start',
});

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function pushIf(errors, condition, path, message) {
  if (condition) errors.push({ path, message });
}

// Shared checks for the extraction core of an entity: type, fields{},
// per-type required field, confidence. `prefix` scopes error paths.
function checkCore(record, errors, prefix = '') {
  const p = (path) => (prefix ? `${prefix}.${path}` : path);

  if (!ENTITY_TYPES.includes(record.type)) {
    errors.push({
      path: p('type'),
      message: `type must be one of ${ENTITY_TYPES.join(', ')}; got ${JSON.stringify(record.type)}`,
    });
  }

  if (!isPlainObject(record.fields)) {
    errors.push({ path: p('fields'), message: 'fields must be an object' });
  } else {
    const required = REQUIRED_FIELD_BY_TYPE[record.type];
    if (required && !isNonEmptyString(record.fields[required])) {
      errors.push({
        path: p(`fields.${required}`),
        message: `${record.type} requires a non-empty fields.${required}`,
      });
    }
  }

  const c = record.confidence;
  pushIf(
    errors,
    typeof c !== 'number' || Number.isNaN(c) || c < 0 || c > 1,
    p('confidence'),
    `confidence must be a number between 0 and 1; got ${JSON.stringify(record.confidence)}`,
  );
}

// Validates a full entity record (envelope included) before it enters the
// entity store. Returns {ok, errors: [{path, message}]}.
export function validateEntity(record) {
  const errors = [];
  if (!isPlainObject(record)) {
    return { ok: false, errors: [{ path: '', message: 'record must be an object' }] };
  }

  pushIf(errors, !isNonEmptyString(record.id), 'id', 'id must be a non-empty string');
  checkCore(record, errors);

  if (!isPlainObject(record.provenance)) {
    errors.push({ path: 'provenance', message: 'provenance must be an object' });
  } else {
    for (const key of ['sourceId', 'chunkId', 'originalSourceText']) {
      pushIf(
        errors,
        !isNonEmptyString(record.provenance[key]),
        `provenance.${key}`,
        `provenance.${key} must be a non-empty string`,
      );
    }
  }

  pushIf(
    errors,
    !isNonEmptyString(record.promptVersion),
    'promptVersion',
    'promptVersion must be a non-empty string',
  );

  pushIf(
    errors,
    !ENTITY_STATUSES.includes(record.status),
    'status',
    `status must be one of ${ENTITY_STATUSES.join(', ')}; got ${JSON.stringify(record.status)}`,
  );

  return { ok: errors.length === 0, errors };
}

export const RELATIONSHIP_KINDS = Object.freeze([
  'speaks-at',
  'located-in',
  'scheduled-at',
]);

export const CHUNK_CLASSIFICATIONS = Object.freeze([
  'schedule-item',
  'header',
  'break',
  'other',
]);

function checkConfidence(value, errors, path) {
  pushIf(
    errors,
    typeof value !== 'number' || Number.isNaN(value) || value < 0 || value > 1,
    path,
    `confidence must be a number between 0 and 1; got ${JSON.stringify(value)}`,
  );
}

function checkEnum(value, allowed, errors, path, label) {
  pushIf(
    errors,
    !allowed.includes(value),
    path,
    `${label} must be one of ${allowed.join(', ')}; got ${JSON.stringify(value)}`,
  );
}

// Validates a full relationship record before it enters the entity graph.
export function validateRelationship(record) {
  const errors = [];
  if (!isPlainObject(record)) {
    return { ok: false, errors: [{ path: '', message: 'record must be an object' }] };
  }

  pushIf(errors, !isNonEmptyString(record.id), 'id', 'id must be a non-empty string');
  checkEnum(record.kind, RELATIONSHIP_KINDS, errors, 'kind', 'kind');
  pushIf(errors, !isNonEmptyString(record.from), 'from', 'from must be a non-empty entity id');
  pushIf(errors, !isNonEmptyString(record.to), 'to', 'to must be a non-empty entity id');
  checkConfidence(record.confidence, errors, 'confidence');

  if (!isPlainObject(record.provenance)) {
    errors.push({ path: 'provenance', message: 'provenance must be an object' });
  } else {
    for (const key of ['sourceId', 'chunkId', 'originalSourceText']) {
      pushIf(
        errors,
        !isNonEmptyString(record.provenance[key]),
        `provenance.${key}`,
        `provenance.${key} must be a non-empty string`,
      );
    }
  }

  pushIf(
    errors,
    !isNonEmptyString(record.promptVersion),
    'promptVersion',
    'promptVersion must be a non-empty string',
  );
  checkEnum(record.status, ENTITY_STATUSES, errors, 'status', 'status');

  return { ok: errors.length === 0, errors };
}

// Raw classify-stage response: {classification, confidence}.
export function validateClassifyResponse(response) {
  const errors = [];
  if (!isPlainObject(response)) {
    return { ok: false, errors: [{ path: '', message: 'response must be a JSON object' }] };
  }
  checkEnum(
    response.classification,
    CHUNK_CLASSIFICATIONS,
    errors,
    'classification',
    'classification',
  );
  checkConfidence(response.confidence, errors, 'confidence');
  return { ok: errors.length === 0, errors };
}

// Each relationship kind has a type signature; edges that violate it are
// contract failures, not graph content.
export const RELATIONSHIP_SIGNATURES = Object.freeze({
  'speaks-at': { from: 'Person', to: 'Session' },
  'located-in': { from: 'Session', to: 'Location' },
  'scheduled-at': { from: 'Session', to: 'TimeSlot' },
});

// Raw relate-stage response: {relationships: [{kind, from, to, confidence}]}.
// Endpoints must name entity ids the prompt offered, and their entity types
// must match the kind's signature.
export function validateRelateResponse(response, { entities }) {
  const errors = [];
  if (!isPlainObject(response)) {
    return { ok: false, errors: [{ path: '', message: 'response must be a JSON object' }] };
  }
  if (!Array.isArray(response.relationships)) {
    return {
      ok: false,
      errors: [{ path: 'relationships', message: 'response must have a relationships array' }],
    };
  }

  const typeById = new Map(entities.map((e) => [e.id, e.type]));

  response.relationships.forEach((item, i) => {
    if (!isPlainObject(item)) {
      errors.push({ path: `relationships[${i}]`, message: 'relationship must be an object' });
      return;
    }
    checkEnum(item.kind, RELATIONSHIP_KINDS, errors, `relationships[${i}].kind`, 'kind');
    const signature = RELATIONSHIP_SIGNATURES[item.kind];
    for (const end of ['from', 'to']) {
      const path = `relationships[${i}].${end}`;
      if (!typeById.has(item[end])) {
        errors.push({
          path,
          message: `${end} must be one of the offered entity ids (${[...typeById.keys()].join(', ')}); got ${JSON.stringify(item[end])}`,
        });
      } else if (signature && typeById.get(item[end]) !== signature[end]) {
        errors.push({
          path,
          message: `${item.kind} requires ${end} to be a ${signature[end]} entity; ${item[end]} is a ${typeById.get(item[end])}`,
        });
      }
    }
    checkConfidence(item.confidence, errors, `relationships[${i}].confidence`);
  });

  return { ok: errors.length === 0, errors };
}

// Raw QC-stage response: {verdicts: [{entityId, verdict, reason?}]}.
export function validateQCResponse(response, { allowedIds }) {
  const errors = [];
  if (!isPlainObject(response)) {
    return { ok: false, errors: [{ path: '', message: 'response must be a JSON object' }] };
  }
  if (!Array.isArray(response.verdicts)) {
    return {
      ok: false,
      errors: [{ path: 'verdicts', message: 'response must have a verdicts array' }],
    };
  }

  response.verdicts.forEach((item, i) => {
    if (!isPlainObject(item)) {
      errors.push({ path: `verdicts[${i}]`, message: 'verdict must be an object' });
      return;
    }
    pushIf(
      errors,
      !allowedIds.includes(item.entityId),
      `verdicts[${i}].entityId`,
      `entityId must be one of the offered entity ids; got ${JSON.stringify(item.entityId)}`,
    );
    checkEnum(item.verdict, ['confirmed', 'suspect'], errors, `verdicts[${i}].verdict`, 'verdict');
  });

  return { ok: errors.length === 0, errors };
}

// Validates the raw LLM extraction response (pre-envelope): the model owes
// {entities: [{type, fields, confidence}]} and nothing more.
export function validateExtractionResponse(response) {
  const errors = [];
  if (!isPlainObject(response)) {
    return { ok: false, errors: [{ path: '', message: 'response must be a JSON object' }] };
  }

  if (!Array.isArray(response.entities)) {
    return {
      ok: false,
      errors: [{ path: 'entities', message: 'response must have an entities array' }],
    };
  }

  response.entities.forEach((item, i) => {
    if (!isPlainObject(item)) {
      errors.push({ path: `entities[${i}]`, message: 'entity must be an object' });
      return;
    }
    checkCore(item, errors, `entities[${i}]`);
  });

  return { ok: errors.length === 0, errors };
}
