// Run of show: the entity graph read back as the thing a producer works
// from — one row per session, in clock order, with its time, place and
// people. Every cell points at the record it came from and carries that
// record's standing (in / waiting / out), so the schedule can show exactly
// which parts a person still has to rule on.
//
// Deterministic; reads state, changes nothing. A guide passage that has a
// time but no drafted session becomes a visible "gap" row rather than
// silently disappearing from the schedule.

import { graphView, ownStanding } from './graph.js';
import { sourcePassages } from './ground.js';

// "9:00 AM", "9am", "12:15 pm", "15:00" -> minutes after midnight, else null.
export function parseClock(text) {
  const match = /^\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\.?\s*$/i.exec(String(text ?? ''));
  if (match) {
    const hour = Number(match[1]) % 12;
    return (match[3].toLowerCase() === 'p' ? hour + 12 : hour) * 60 + Number(match[2] ?? 0);
  }
  const plain = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(String(text ?? ''));
  if (plain && Number(plain[1]) < 24 && Number(plain[2]) < 60) return Number(plain[1]) * 60 + Number(plain[2]);
  return null;
}

const same = (a, b) =>
  String(a ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') ===
  String(b ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

const RANK = { in: 0, waiting: 1, out: 2 };
const worst = (...standings) => standings.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'in');

export function buildRunOfShow({ entities = [], relationships = [], chunks = [] }) {
  const { standing } = graphView({ entities, relationships });
  const byId = new Map(entities.map((e) => [e.id, e]));
  const used = new Set();

  const part = (text, record) => ({
    text,
    recordId: record.id,
    standing: standing[record.id].standing,
    by: standing[record.id].by,
  });

  // A cell fed by a link (session -> TimeSlot/Location) or, failing that, by
  // the session's own field — matched to a record of that name when one exists.
  function cell(session, { kind, type, keyField, fallbackField }) {
    const rel = relationships.find((r) => r.kind === kind && r.from === session.id && byId.get(r.to)?.type === type);
    if (rel) {
      const target = byId.get(rel.to);
      used.add(target.id);
      return {
        ...part(target.fields[keyField], target),
        standing: worst(standing[target.id].standing, ownStanding(rel).standing),
      };
    }
    const text = session.fields[fallbackField];
    if (!text) return null;
    const match = entities.find((e) => e.type === type && same(e.fields[keyField], text));
    if (match) {
      used.add(match.id);
      return part(text, match);
    }
    return part(text, session);
  }

  const rows = [];
  for (const session of entities.filter((e) => e.type === 'Session')) {
    used.add(session.id);
    const time = cell(session, { kind: 'scheduled-at', type: 'TimeSlot', keyField: 'start', fallbackField: 'time' });
    const place = cell(session, { kind: 'located-in', type: 'Location', keyField: 'name', fallbackField: 'location' });
    const people = relationships
      .filter((r) => r.kind === 'speaks-at' && r.to === session.id && byId.has(r.from))
      .map((r) => {
        const person = byId.get(r.from);
        used.add(person.id);
        // the person's organization, when the crew also drafted it as a record
        const org = person.fields.affiliation
          ? entities.find((e) => e.type === 'Organization' && same(e.fields.name, person.fields.affiliation))
          : null;
        if (org) used.add(org.id);
        return {
          name: person.fields.name,
          affiliation: person.fields.affiliation ?? null,
          org: org ? part(person.fields.affiliation, org) : null,
          recordId: person.id,
          linkId: r.id,
          // the row shows the session's own standing; the person's cell answers
          // for the person and for the link that puts them here
          standing: worst(standing[person.id].standing, ownStanding(r).standing),
          by: standing[person.id].by,
        };
      });
    rows.push({
      kind: 'session',
      id: session.id,
      minutes: parseClock(time?.text),
      standing: standing[session.id].standing,
      by: standing[session.id].by,
      title: part(session.fields.title, session),
      time,
      place,
      people,
    });
  }

  // Gap rows: a passage with a time but no session drafted from it.
  const chunksWithSession = new Set(
    entities.filter((e) => e.type === 'Session').flatMap((e) => sourcePassages(e, chunks).map((p) => p.chunkId)),
  );
  for (const slot of entities.filter((e) => e.type === 'TimeSlot' && !used.has(e.id))) {
    const chunkId = slot.provenance?.chunkId;
    if (chunksWithSession.has(chunkId)) continue;
    used.add(slot.id);
    const location = entities.find(
      (e) => e.type === 'Location' && !used.has(e.id) && sourcePassages(e, chunks).some((p) => p.chunkId === chunkId),
    );
    if (location) used.add(location.id);
    rows.push({
      kind: 'gap',
      id: slot.id,
      minutes: parseClock(slot.fields.start),
      standing: standing[slot.id].standing,
      by: standing[slot.id].by,
      title: null,
      time: part(slot.fields.start, slot),
      place: location ? part(location.fields.name, location) : null,
      people: [],
      chunkId,
      sourceText: slot.provenance?.originalSourceText ?? '',
    });
  }

  rows.sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity));

  const KEY = { Session: 'title', Person: 'name', Location: 'name', Organization: 'name', TimeSlot: 'start' };
  const others = entities
    .filter((e) => !used.has(e.id))
    .map((e) => ({ type: e.type, ...part(e.fields[KEY[e.type]] ?? '', e) }));

  return { rows, others };
}

// One CSV cell: quoted when needed, and never able to start a spreadsheet
// formula (cells opening with = + - @ are prefixed with an apostrophe).
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// The run of show as a spreadsheet. Held-back rows and people are left out;
// anything still waiting on a person is named in Notes rather than passed
// off as settled.
export function runOfShowToCSV({ rows }) {
  const lines = [['Time', 'Session', 'Place', 'People', 'Notes']];
  for (const row of rows) {
    if (row.standing === 'out') continue;
    const waiting = [];
    const show = (cellPart) => {
      if (!cellPart || cellPart.standing === 'out') return '';
      if (cellPart.standing === 'waiting') waiting.push(cellPart.text);
      return cellPart.text;
    };
    const time = show(row.time);
    const title = show(row.title);
    const place = show(row.place);
    const people = [];
    for (const person of row.people) {
      if (person.standing === 'out') continue;
      if (person.standing === 'waiting') {
        waiting.push(person.name);
        continue;
      }
      if (person.org?.standing === 'waiting') waiting.push(person.org.text);
      const affiliation = person.org?.standing === 'out' ? null : person.affiliation;
      people.push(affiliation ? `${person.name} (${affiliation})` : person.name);
    }
    const notes = [];
    if (row.kind === 'gap') notes.push(`No session drafted — the guide says: ${row.sourceText.split('\n')[0]}`);
    if (waiting.length > 0) notes.push(`Waiting for a decision: ${[...new Set(waiting)].join('; ')}`);
    lines.push([time, title, place, people.join('; '), notes.join(' · ')]);
  }
  return lines.map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
