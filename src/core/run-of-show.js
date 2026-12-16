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
import { recordDays } from './days.js';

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

// The first clock time written in a text: "2:00pm-2:45pm" -> 840,
// "Thursday, 4:15 PM" -> 975, "10.30am" -> 630. A range gives its start,
// with the end's am/pm when the start has none: "1-2pm" -> 780,
// "11-1pm" -> 660. Null when there is no clock time.
export function leadingClock(text) {
  const t = String(text ?? '');
  const num = '(\\d{1,2})(?:[:.](\\d{2}))?';
  const range = new RegExp(`(?<![\\d:.])${num}\\s*(?:([ap])\\.?\\s*m\\b\\.?)?\\s*(?:-|–|—|to)\\s*${num}\\s*([ap])\\.?\\s*m\\b`, 'i').exec(t);
  if (range) {
    const [, h1, m1, own, h2, , end] = range;
    if (Number(h1) > 12 || Number(m1 ?? 0) > 59) return null;
    let meridiem = (own ?? end).toLowerCase();
    // "11-1pm" runs from 11 am; "1-2pm" from 1 pm.
    if (!own && end.toLowerCase() === 'p' && Number(h1) % 12 > Number(h2) % 12) meridiem = 'a';
    return parseClock(`${h1}:${m1 ?? '00'} ${meridiem}m`);
  }
  const single = new RegExp(`(?<![\\d:.])${num}\\s*([ap])\\.?\\s*m\\b`, 'i').exec(t);
  if (single) {
    if (Number(single[1]) > 12 || Number(single[2] ?? 0) > 59) return null;
    return parseClock(`${single[1]}:${single[2] ?? '00'} ${single[3]}m`);
  }
  const plain = /(?<![\d:.])(\d{1,2}):(\d{2})(?![\d:])/.exec(t);
  return plain ? parseClock(`${plain[1]}:${plain[2]}`) : null;
}

const same = (a, b) =>
  String(a ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') ===
  String(b ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

const RANK = { in: 0, waiting: 1, out: 2 };
const worst = (...standings) => standings.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'in');

export function buildRunOfShow({ entities = [], relationships = [], chunks = [], corrections = [], event = null }) {
  const { standing } = graphView({ entities, relationships });
  const byId = new Map(entities.map((e) => [e.id, e]));
  const days = recordDays({ chunks, entities, event, corrections });
  const used = new Set();

  const part = (text, record) => ({
    text,
    recordId: record.id,
    standing: standing[record.id].standing,
    by: standing[record.id].by,
  });

  const corrected = (record, field) => corrections.some((c) => c.recordId === record.id && c.field === field);

  // A cell fed by a link (session -> TimeSlot/Location) or, failing that, by
  // the session's own field — matched to a record of that name when one exists.
  //
  // A session can carry two links of a kind: the AI may tie it to the room
  // in the guide and to the room on a "changes since printing" page. The
  // link that agrees with the session's own field wins. When a person fixed
  // that field and no link agrees, the person's word wins over every link.
  function cell(session, { kind, type, keyField, fallbackField, agrees }) {
    const text = session.fields[fallbackField];
    const links = relationships.filter((r) => r.kind === kind && r.from === session.id && byId.get(r.to)?.type === type);
    const rel =
      links.find((r) => text && ownStanding(r).standing !== 'out' && agrees(byId.get(r.to).fields[keyField], text)) ??
      (text && corrected(session, fallbackField) ? null : links[0]);
    if (rel) {
      const target = byId.get(rel.to);
      used.add(target.id);
      return {
        ...part(target.fields[keyField], target),
        standing: worst(standing[target.id].standing, ownStanding(rel).standing),
      };
    }
    if (!text) return null;
    const match = entities.find((e) => e.type === type && same(e.fields[keyField], text));
    if (match) {
      used.add(match.id);
      return part(text, match);
    }
    return part(text, session);
  }
  const sameTime = (a, b) => leadingClock(a) !== null && leadingClock(a) === leadingClock(b);

  const rows = [];
  for (const session of entities.filter((e) => e.type === 'Session')) {
    used.add(session.id);
    const time = cell(session, { kind: 'scheduled-at', type: 'TimeSlot', keyField: 'start', fallbackField: 'time', agrees: sameTime });
    const place = cell(session, { kind: 'located-in', type: 'Location', keyField: 'name', fallbackField: 'location', agrees: same });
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
      day: days[session.id] ?? null,
      minutes: leadingClock(time?.text),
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
      day: days[slot.id] ?? null,
      minutes: leadingClock(slot.fields.start),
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

  // By day, then by clock; a row with no day comes after the days.
  rows.sort(
    (a, b) =>
      (a.day ?? '\uffff').localeCompare(b.day ?? '\uffff') || (a.minutes ?? Infinity) - (b.minutes ?? Infinity),
  );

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
// A guide that runs over several days gets a Day column.
export function runOfShowToCSV({ rows }) {
  const byDay = rows.some((row) => row.day);
  const lines = [[...(byDay ? ['Day'] : []), 'Time', 'Session', 'Place', 'People', 'Notes']];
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
    lines.push([...(byDay ? [row.day ?? ''] : []), time, title, place, people.join('; '), notes.join(' · ')]);
  }
  return lines.map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
