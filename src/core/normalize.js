// Deterministic normalize stage: cleans field values without judgment.
// Whitespace is collapsed and empty/null optional fields are dropped —
// nothing is rewritten, so provenance stays honest.

export function normalizeEntity(entity) {
  const fields = {};
  for (const [key, value] of Object.entries(entity.fields)) {
    if (value === null || value === undefined) continue;
    if (typeof value === 'string') {
      const clean = value.replace(/\s+/g, ' ').trim();
      if (clean.length === 0) continue;
      // models write "null"/"N/A" as strings despite instructions
      if (/^(null|none|n\/a|unknown)$/i.test(clean)) continue;
      fields[key] = clean;
    } else {
      fields[key] = value;
    }
  }
  return { ...entity, fields };
}
