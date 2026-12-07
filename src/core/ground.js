// Deterministic grounding check: can every value on a record be pointed to
// in the guide passage it came from? The match ignores case, spacing and
// punctuation ("9:00am" finds "9:00 AM") but never meaning — a value the
// model rephrased or invented is simply not found. Not-found values demote a
// record to review (see route.js); found values give the reviewer the exact
// span to look at. No LLM involvement.

const WORD_CHAR = /[\p{L}\p{N}]/u;

// Letters and digits only, lowercased, with a map back to original offsets.
function squash(text) {
  const chars = [];
  const map = [];
  for (let i = 0; i < text.length; i++) {
    if (WORD_CHAR.test(text[i])) {
      chars.push(text[i].toLowerCase());
      map.push(i);
    }
  }
  return { squashed: chars.join(''), map };
}

const LETTER = /\p{L}/u;
const DIGIT = /\p{N}/u;
// Two characters that would read as one word or one number if adjacent.
const runsOn = (a, b) =>
  a !== undefined && b !== undefined && ((LETTER.test(a) && LETTER.test(b)) || (DIGIT.test(a) && DIGIT.test(b)));

// Every place `value` appears in `text`, as {start, end} offsets into the
// original text. A match must stand on its own: "Room 1" is not found inside
// "Room 118", nor "Art" inside "Start", and a match never runs across a line
// break the value itself does not contain.
export function locateAll(value, text) {
  const original = String(text ?? '');
  const needle = squash(String(value ?? '')).squashed;
  if (needle.length === 0) return [];
  const multiline = String(value).trim().includes('\n');
  const { squashed, map } = squash(original);
  const spans = [];
  for (let at = squashed.indexOf(needle); at !== -1; at = squashed.indexOf(needle, at + 1)) {
    const start = map[at];
    const end = map[at + needle.length - 1] + 1;
    if (runsOn(original[start - 1], original[start])) continue;
    if (runsOn(original[end - 1], original[end])) continue;
    if (!multiline && original.slice(start, end).includes('\n')) continue;
    spans.push({ start, end });
  }
  return spans;
}

// The first place `value` appears in `text`; null when it does not appear.
export function locate(value, text) {
  return locateAll(value, text)[0] ?? null;
}

// Every guide passage a record was drafted from: its own, plus those of the
// duplicates merged into it. Runs exported before `mergedSources` existed
// carry only `mergedFrom` ids; record ids are `<chunkId>-<n>`, so the chunk
// is recovered from the id.
export function sourcePassages(record, chunks = []) {
  const passages = [];
  const add = (chunkId, text) => {
    if (text && !passages.some((p) => p.chunkId === chunkId)) passages.push({ chunkId, text });
  };
  add(record.provenance?.chunkId, record.provenance?.originalSourceText);

  if (record.mergedSources) {
    for (const source of record.mergedSources) add(source.chunkId, source.originalSourceText);
  } else {
    for (const mergedId of record.mergedFrom ?? []) {
      const chunk = chunks
        .filter((c) => mergedId.startsWith(`${c.id}-`))
        .sort((a, b) => b.id.length - a.id.length)[0];
      if (chunk) add(chunk.id, chunk.text);
    }
  }
  return passages;
}

// A Session title that stops partway through its line of the guide, where
// the words that follow it are used nowhere else in the record ("Opening
// Keynote" from "Opening Keynote: The Next Decade of Event Technology").
// Every word of such a title is in the guide, so the not-found check passes
// it; this catches what was left out. Returns {field, rest, suggestion} or
// null. Titles only: a name in a list of names is always followed by more.
function cutShortTitle(entity, passages) {
  if (entity.type !== 'Session') return null;
  const title = entity.fields?.title;
  let found = null;
  for (const passage of passages) {
    // every place the title appears: it is only cut short if none of them
    // runs to the end of its line
    for (const span of locateAll(title, passage.text)) {
      const lineEnd = passage.text.indexOf('\n', span.end);
      const rest = passage.text.slice(span.end, lineEnd === -1 ? passage.text.length : lineEnd);
      // blank out anything the record already uses in another field
      let leftover = rest;
      for (const [field, value] of Object.entries(entity.fields)) {
        if (field === 'title') continue;
        for (let at = locate(value, leftover); at; at = locate(value, leftover)) {
          leftover = leftover.slice(0, at.start) + ' '.repeat(at.end - at.start) + leftover.slice(at.end);
        }
      }
      if (squash(leftover).squashed.length === 0) return null;
      found ??= {
        field: 'title',
        rest: rest.trim(),
        suggestion: (passage.text.slice(span.start, span.end) + rest).trim(),
      };
    }
  }
  return found;
}

// {ungrounded: [fieldName, ...], cutShort} — the fields whose value appears
// in none of the record's source passages, and a title cut short (or null).
export function groundEntity(entity, chunks = []) {
  const passages = sourcePassages(entity, chunks);
  const ungrounded = [];
  for (const [field, value] of Object.entries(entity.fields ?? {})) {
    if (!passages.some((p) => locate(value, p.text))) ungrounded.push(field);
  }
  return { ungrounded, cutShort: cutShortTitle(entity, passages) };
}

// The record's passages, each with the spans where its field values appear:
// [{chunkId, text, marks: [{field, start, end}]}]. Marks are in field order.
export function markPassages(entity, chunks = []) {
  return sourcePassages(entity, chunks).map((passage) => {
    const marks = [];
    for (const [field, value] of Object.entries(entity.fields ?? {})) {
      const span = locate(value, passage.text);
      if (span) marks.push({ field, ...span });
    }
    return { ...passage, marks };
  });
}
