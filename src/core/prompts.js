// Provider-neutral prompt text for the extraction stage agent.
// Versioned so every record can say which prompt produced it.

import { ENTITY_TYPES, REQUIRED_FIELD_BY_TYPE } from './schema.js';

export const PROMPT_VERSION = 'extract-v1';

const SYSTEM = `You are an extraction agent for event program guides.
You extract entities from ONE chunk of guide text. You never invent
information that is not in the text. If a value is uncertain, lower the
confidence rather than guessing.

Entity types: ${ENTITY_TYPES.join(', ')}.
Required field per type: ${Object.entries(REQUIRED_FIELD_BY_TYPE)
  .map(([type, field]) => `${type}.${field}`)
  .join(', ')}.

Respond with ONLY a JSON object, no prose, no code fences, of the form:
{"entities": [{"type": "<one of the types>", "fields": {<string fields>},
"confidence": <number 0..1>}]}

"fields" MUST be a JSON object whose values are strings — never an array,
string, or null. One entity per record: three panelists means three separate
Person entities. Every place mentioned gets its own Location entity and every
time mentioned gets its own TimeSlot entity, even when they also appear as
Session fields. Example for "9:00 AM - Opening Keynote, Main Hall, Speaker:
Jane Doe (Acme Corp)":
{"entities": [
  {"type": "Session", "fields": {"title": "Opening Keynote", "time": "9:00 AM",
   "location": "Main Hall"}, "confidence": 0.9},
  {"type": "Person", "fields": {"name": "Jane Doe", "affiliation": "Acme Corp"},
   "confidence": 0.85},
  {"type": "Location", "fields": {"name": "Main Hall"}, "confidence": 0.9},
  {"type": "TimeSlot", "fields": {"start": "9:00 AM"}, "confidence": 0.9}
]}

An empty chunk (a lunch break with no details, a page header) may yield
{"entities": []}. Other useful fields when present in the text: Session.time,
Session.location, Person.affiliation, Person.role, TimeSlot.label.`;

export function buildExtractionMessages(chunk) {
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `Extract entities from this chunk:\n\n${chunk.text}` },
  ];
}

// Generic repair turn: replay the conversation, quote the structured errors,
// ask for a corrected response. Shared by every LLM stage.
export function appendRepair(baseMessages, rawResponse, errors) {
  const errorLines = errors
    .map((e) => (e.path ? `- ${e.path}: ${e.message}` : `- ${e.message}`))
    .join('\n');
  return [
    ...baseMessages,
    { role: 'assistant', content: rawResponse },
    {
      role: 'user',
      content: `That response was not valid JSON matching the contract. Problems:\n${errorLines}\n\nRespond again with ONLY the corrected JSON object.`,
    },
  ];
}

export function buildRepairMessages(chunk, rawResponse, errors) {
  return appendRepair(buildExtractionMessages(chunk), rawResponse, errors);
}

// --- classify stage ---

export const CLASSIFY_PROMPT_VERSION = 'classify-v1';

const CLASSIFY_SYSTEM = `You classify ONE chunk of an event program guide.
Labels:
- "schedule-item": a programmed item — talk, panel, workshop, ceremony — usually with a time, title, place, or people.
- "break": a pause in the program (lunch, coffee, networking) even if it has a time and place.
- "header": a title line, date line, page heading, or section divider with no programmed content of its own.
- "other": anything else (notes, sponsor blurbs, logistics text).

Respond with ONLY a JSON object, no prose, no code fences:
{"classification": "<one label>", "confidence": <number 0..1>}`;

export function buildClassifyMessages(chunk) {
  return [
    { role: 'system', content: CLASSIFY_SYSTEM },
    { role: 'user', content: `Classify this chunk:\n\n${chunk.text}` },
  ];
}

// --- relate stage ---

export const RELATE_PROMPT_VERSION = 'relate-v1';

const RELATE_SYSTEM = `You identify relationships between entities extracted
from ONE chunk of an event program guide. Relationship kinds, with their
REQUIRED endpoint types (an edge with any other endpoint types is invalid):
- "speaks-at": from a Person, to the Session they speak at, lead, host, or sit on a panel of. Person → Session only.
- "located-in": from a Session, to the Location where it happens. Session → Location only.
- "scheduled-at": from a Session, to the TimeSlot when it happens. Session → TimeSlot only.

Never relate a Person to a Person, a Location to anything, or a TimeSlot to
anything — those edges do not exist in this vocabulary.

Use ONLY the entity ids you are given — never invent ids. Only state
relationships the chunk text supports. If a value is uncertain, lower the
confidence rather than guessing.

Respond with ONLY a JSON object, no prose, no code fences:
{"relationships": [{"kind": "<one kind>", "from": "<entity id>",
"to": "<entity id>", "confidence": <number 0..1>}]}

No relationships is a valid answer: {"relationships": []}

Example. Given entities:
- id: s1 · type: Session · title="Morning Talk"
- id: p1 · type: Person · name="Ana Ruiz"
- id: l1 · type: Location · name="Hall B"
- id: t1 · type: TimeSlot · start="11:00 AM"
for a chunk saying Ana Ruiz gives Morning Talk in Hall B at 11:00 AM:
{"relationships": [
  {"kind": "speaks-at", "from": "p1", "to": "s1", "confidence": 0.9},
  {"kind": "located-in", "from": "s1", "to": "l1", "confidence": 0.9},
  {"kind": "scheduled-at", "from": "s1", "to": "t1", "confidence": 0.9}
]}`;

function describeEntity(entity) {
  const fieldText = Object.entries(entity.fields)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(', ');
  return `- id: ${entity.id} · type: ${entity.type} · ${fieldText}`;
}

export function buildRelateMessages(chunk, entities) {
  return [
    { role: 'system', content: RELATE_SYSTEM },
    {
      role: 'user',
      content: `Chunk text:\n\n${chunk.text}\n\nEntities extracted from this chunk:\n${entities
        .map(describeEntity)
        .join('\n')}\n\nWhich relationships does the text support?`,
    },
  ];
}

// --- QC stage ---

export const QC_PROMPT_VERSION = 'qc-v1';

// Per the Brain's local-models note: QC works best as explicit spec checks
// against given material, not open-ended judgment.
const QC_SYSTEM = `You are a quality-control checker for entities extracted
from ONE chunk of an event program guide. For EACH entity, apply exactly
these checks against the chunk text:
1. Grounding: does the entity's key field (title/name/start) appear in the
   chunk text, allowing minor formatting differences?
2. Type sanity: is the type right for what the text says (a person is a
   Person, a room is a Location, a time is a TimeSlot, an activity is a
   Session)?
3. No invention: does every field value come from the text rather than
   outside knowledge?

An entity that passes all checks is "confirmed"; any failed check makes it
"suspect" with a short reason naming the failed check.

Respond with ONLY a JSON object, no prose, no code fences:
{"verdicts": [{"entityId": "<id>", "verdict": "confirmed" | "suspect",
"reason": "<only when suspect>"}]}

Give a verdict for every entity you were given, each id exactly once.`;

export function buildQCMessages(chunk, entities) {
  return [
    { role: 'system', content: QC_SYSTEM },
    {
      role: 'user',
      content: `Chunk text:\n\n${chunk.text}\n\nExtracted entities to check:\n${entities
        .map(describeEntity)
        .join('\n')}`,
    },
  ];
}
