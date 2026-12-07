// Flight manifest: a spreadsheet of who arrives when, read by plain rules.
// No AI reads this. A manifest is already a table, so the honest tool is a
// parser; the same trust rule still applies. A row the rules are sure of is
// filed "by rule". A row they are not sure of waits for a person:
//   - the traveler's name is close to someone in the guide, but not the same
//   - the row has a problem (no time, no flight, a date that cannot be read)
//   - the same traveler is listed twice
// A traveler who is simply not in the guide (crew, a sponsor's guest) is
// filed without a link; that is normal for a manifest.

import { parseCSVRows } from './csv.js';
import { findDateIn, isCalendarDate } from './event-date.js';

// Which column is which, by the words people put in the header row. The
// words are in order of how sure they are: "arrival date" beats "date".
const COLUMNS = {
  traveler: ['traveler', 'traveller', 'passenger', 'full name', 'name', 'attendee', 'guest'],
  firstName: ['first name', 'given name', 'first'],
  lastName: ['last name', 'surname', 'family name', 'last'],
  phone: ['mobile', 'mobile phone', 'cell', 'cell phone', 'phone number', 'phone'],
  airline: ['airline', 'carrier'],
  flight: ['flight number', 'flight no', 'flight #', 'flight'],
  from: ['from', 'origin', 'departure airport', 'departing', 'departs', 'dep'],
  to: ['to', 'destination', 'arrival airport', 'arrives at', 'airport', 'arr'],
  date: ['arrival date', 'arr date', 'arrives on', 'date', 'day'],
  time: ['arrival time', 'arr time', 'eta', 'arrives', 'landing', 'time'],
  pickup: ['pickup', 'pick up', 'driver', 'ground transport', 'transport', 'met by', 'transfer'],
  notes: ['notes', 'note', 'comments', 'remarks'],
};

export const ARRIVAL_FIELDS = ['traveler', 'phone', 'airline', 'flight', 'from', 'to', 'date', 'time', 'pickup', 'notes'];

export const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const key = (value) => clean(value).toLowerCase().replace(/[^\p{L}\p{N}# ]/gu, ' ').replace(/\s+/g, ' ').trim();
export const EMPTY = /^(|-|–|—|n\/a|na|none|null|tbd|tba|tbc|unknown|\?+)$/i;

// The column for each field: the header whose word is the surest for it.
// columns: {field: [header words, surest first]}. Shared with the inventory
// reader.
export function mapColumns(header, columns) {
  const map = {};
  const rank = {};
  header.forEach((cell, index) => {
    const name = key(cell);
    for (const [field, words] of Object.entries(columns)) {
      const at = words.indexOf(name);
      if (at >= 0 && (rank[field] === undefined || at < rank[field])) {
        map[field] = index;
        rank[field] = at;
      }
    }
  });
  return map;
}

function mapHeader(header) {
  const map = mapColumns(header, COLUMNS);
  // split name columns say more than one loose "Name" or "Guest" column
  if (map.firstName !== undefined && map.lastName !== undefined) delete map.traveler;
  return map;
}

// ---------- names ----------

const TITLES = new Set(['dr', 'mr', 'mrs', 'ms', 'mx', 'prof', 'professor', 'sir', 'dame', 'rev']);
const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'phd', 'md', 'esq', 'cpa', 'dds', 'rn']);
const ALSO_GIVEN_NAMES = new Set(['md', 'ii']);
const bare = (word) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// "Fontaine, Alicia" -> "Alicia Fontaine"; "Webb, Marcus, Jr." -> "Marcus
// Webb Jr.". Only the order changes.
export function displayName(raw) {
  const text = clean(raw);
  const parts = text.split(',').map((part) => part.trim()).filter(Boolean);
  // "Marcus Webb, PhD" and "Webb, Jr." are a name and a suffix; "Rahman, Md"
  // is last, first, because Md and Ii are also given names
  const second = bare(parts[1] ?? '');
  if (parts.length === 2 && SUFFIXES.has(second) && (/\s/.test(parts[0]) || !ALSO_GIVEN_NAMES.has(second))) {
    return `${parts[0]} ${parts[1]}`;
  }
  if (parts.length === 2) return `${parts[1]} ${parts[0]}`;
  if (parts.length === 3 && SUFFIXES.has(bare(parts[2]))) return `${parts[1]} ${parts[0]} ${parts[2]}`;
  return text;
}

// A name as {words, extras}: the words without titles, case or punctuation;
// the extras are what sits around a name ("Jr.", "PhD", "(Stagecraft)").
function nameParts(name) {
  const extras = [];
  const text = displayName(name).replace(/\(([^)]*)\)/g, (_, inside) => {
    extras.push(bare(inside));
    return ' ';
  });
  const words = [];
  for (const word of text.toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, ' ').split(/\s+/)) {
    if (!word || TITLES.has(word)) continue;
    if (SUFFIXES.has(word) && words.length > 0) extras.push(word);
    else words.push(word);
  }
  return { words, extras: extras.filter(Boolean).sort().join(' ') };
}

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = keep;
    }
  }
  return row[b.length];
}

// How a manifest name sits beside a guide name: 'exact', 'close' or 'none'.
// Exact means the same words once titles and order are set aside. Close
// means a person should look: an initial ("M. Webb"), a last name alone, a
// spelling one or two letters off, or a "Jr." on one side only.
export function compareNames(manifestName, guideName) {
  const { words: a, extras: extrasA } = nameParts(manifestName);
  const { words: b, extras: extrasB } = nameParts(guideName);
  if (a.length === 0 || b.length === 0) return 'none';
  if (a.join(' ') === b.join(' ')) return extrasA === extrasB ? 'exact' : 'close';

  const lastA = a.at(-1);
  const lastB = b.at(-1);
  if (lastA === lastB) {
    if (a.length === 1 || b.length === 1) return 'close'; // a last name alone
    const [firstA, firstB] = [a[0], b[0]];
    if (firstA.length === 1 || firstB.length === 1) return firstA[0] === firstB[0] ? 'close' : 'none';
    if (firstA === firstB) return 'close'; // same first and last, a middle name differs
    if (editDistance(firstA, firstB) <= 2) return 'close';
    return 'none';
  }
  const [joinedA, joinedB] = [a.join(' '), b.join(' ')];
  if (joinedA.length >= 6 && editDistance(joinedA, joinedB) <= 2) return 'close';
  return 'none';
}

// Finds the guide person a traveler is. people: [{id, name}].
// One exact match -> exact. Otherwise any exact or close candidates -> close
// (two people with the same name is a question for a person, not a rule).
// candidates lists everyone the traveler could be; candidateId is the first.
export function matchTraveler(traveler, people = []) {
  const exact = people.filter((p) => compareNames(traveler, p.name) === 'exact');
  const found = (kind, list) => ({
    kind,
    candidateId: list[0].id,
    candidateName: list[0].name,
    candidates: list.map((p) => ({ id: p.id, name: p.name })),
  });
  if (exact.length === 1) return found('exact', exact);
  const close = exact.length > 1 ? exact : people.filter((p) => compareNames(traveler, p.name) === 'close');
  if (close.length > 0) return found('close', close);
  return { kind: 'none', candidateId: null, candidateName: null, candidates: [] };
}

// ---------- cells ----------

// "ua482", "UA 482", "DL-2291" -> "UA 482"; anything else is left as typed.
export function tidyFlight(raw) {
  const text = clean(raw).toUpperCase();
  const m = /^([A-Z][A-Z0-9]|[A-Z0-9][A-Z])[\s-]?(\d{1,4})$/.exec(text);
  return m ? `${m[1]} ${m[2]}` : clean(raw);
}

const isFlight = (text) => /^([A-Z][A-Z0-9]|[A-Z0-9][A-Z]) \d{1,4}$/.test(text);

// Minutes after midnight for a time of day, else null. Strict: "3:99 PM",
// "15:45 PM" and "99 PM" are not times.
export function clockMinutes(raw) {
  const text = clean(raw).toLowerCase().replace(/(\d)\.(\d{2})/, '$1:$2');
  if (text === 'noon' || text === '12 noon') return 12 * 60;
  if (text === 'midnight' || text === '12 midnight') return 0;
  const half = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\.?$/.exec(text);
  if (half) {
    const [hour, minute] = [Number(half[1]), Number(half[2] ?? 0)];
    if (hour < 1 || hour > 12 || minute > 59) return null;
    return ((hour % 12) + (half[3] === 'p' ? 12 : 0)) * 60 + minute;
  }
  const full = /^(\d{1,2}):(\d{2})$/.exec(text) ?? /^(\d{2})(\d{2})$/.exec(text);
  if (full) {
    const [hour, minute] = [Number(full[1]), Number(full[2])];
    return hour < 24 && minute < 60 ? hour * 60 + minute : null;
  }
  return null;
}

// "3:45 PM", "15:45", "1545", "3.45pm", "noon" -> "3:45 PM", else null.
export function tidyTime(raw) {
  const minutes = clockMinutes(raw);
  if (minutes === null) return null;
  const hour = Math.floor(minutes / 60);
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${String(minutes % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

const WEEKDAY = '(?:(?:mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sun)[a-z]*\\.?,?\\s+)?';
// "10/9", "10/9/2026" or "10-9-2026". A dash needs all three parts and
// the separators have to agree: "9-11" and "10/9-11" are ranges, not dates.
const SLASHED = new RegExp(`^${WEEKDAY}(\\d{1,2})/(\\d{1,2})(?:/(\\d{2}|\\d{4}))?$`, 'i');
const DASHED = new RegExp(`^${WEEKDAY}(\\d{1,2})-(\\d{1,2})-(\\d{2}|\\d{4})$`, 'i');
const SLASH_DATE = { exec: (text) => SLASHED.exec(text) ?? DASHED.exec(text) };
const WORD_DATE = new RegExp(`^${WEEKDAY}[a-z]{3,9}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+(?:19|20)\\d{2})?$`, 'i');

// Whether a column of dates is written month first ('md'), day first
// ('dm'), or says both in different rows ('mixed'). "13/10" can only be day
// first. With nothing to go on, month first.
export function dateOrder(rawDates) {
  let [monthFirst, dayFirst] = [false, false];
  for (const raw of rawDates) {
    const m = SLASH_DATE.exec(clean(raw));
    if (!m) continue;
    if (Number(m[1]) > 12 && Number(m[2]) <= 12) dayFirst = true;
    if (Number(m[2]) > 12 && Number(m[1]) <= 12) monthFirst = true;
  }
  return monthFirst && dayFirst ? 'mixed' : dayFirst ? 'dm' : 'md';
}

// "10/9/2026", "10/9", "2026-10-09", "Fri Oct 9" -> "2026-10-09", else null.
// The whole cell has to be one date: "10/9 - 10/11" and "Oct 9 or 10" are
// not read. A date with no year takes fallbackYear (the event's year).
export function tidyDate(raw, fallbackYear, order = 'md') {
  const text = clean(raw);
  if (isCalendarDate(text)) return text;
  const slash = SLASH_DATE.exec(text);
  if (slash) {
    if (order === 'mixed') return null;
    let year = slash[3] === undefined ? Number(fallbackYear) : Number(slash[3]);
    if (slash[3]?.length === 2) year += 2000;
    const [month, day] = order === 'dm' ? [slash[2], slash[1]] : [slash[1], slash[2]];
    const date = `${String(year).padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    return isCalendarDate(date) ? date : null;
  }
  return WORD_DATE.test(text) ? findDateIn(text, Number(fallbackYear)) : null;
}

// ---------- rows ----------

// What is wrong with a row, as short codes the page turns into sentences.
export function problemsOf(fields) {
  const problems = [];
  if (EMPTY.test(clean(fields.traveler))) problems.push('no-name');
  if (!fields.date) problems.push('no-date');
  if (!fields.time) problems.push('no-time');
  if (!fields.flight) problems.push('no-flight');
  else if (!isFlight(fields.flight)) problems.push('odd-flight');
  return problems;
}

const DECISIONS = ['approved', 'same-person', 'different-person', 'corrected', 'held'];

// The name question is open: the rules found someone close and no person
// has said who the traveler is.
const nameOpen = (row) => row.match.kind === 'close' && !row.personId && row.decision?.decision !== 'different-person';

// A row's status, worked out from the row itself: the rules before anyone
// has ruled on it, the person's decision after. Never trusted from a file.
export function statusOf(row) {
  const decision = row.decision?.decision;
  if (decision === 'held') return 'held';
  if (decision === 'corrected') return nameOpen(row) ? 'in-review' : 'corrected';
  if (decision) return 'accepted';
  return row.problems.length > 0 || row.listedTwice || row.match.kind === 'close' ? 'in-review' : 'auto-accepted';
}

// Reads a manifest. people: the guide's people, [{id, name}], leaving out
// anyone a person held back. eventYear fills in a date written without one.
// Returns {ok, arrivals: {fileName, rows}} or {ok: false, error}.
export function readManifest(csvText, { people = [], eventYear, fileName = 'manifest.csv' } = {}) {
  const text = String(csvText ?? '').replace(/^﻿/, '');
  const table = parseCSVRows(text).filter((row) => row.some((cell) => clean(cell) !== ''));
  if (table.length < 2) return { ok: false, error: 'the file has no rows under its header' };

  const columns = mapHeader(table[0]);
  const hasName = columns.traveler !== undefined || columns.lastName !== undefined;
  if (!hasName) return { ok: false, error: 'no column for the traveler’s name was found' };
  if (columns.flight === undefined && columns.time === undefined) {
    return { ok: false, error: 'no column for a flight or an arrival time was found' };
  }

  const raw = (row, field) => (columns[field] === undefined ? '' : clean(row[columns[field]]));
  const cell = (row, field) => (EMPTY.test(raw(row, field)) ? '' : raw(row, field));
  const order = dateOrder(table.slice(1).map((row) => raw(row, 'date')));

  const rows = [];
  table.slice(1).forEach((row, index) => {
    // a name is kept as typed: someone really is called "Na"
    const rawName = columns.traveler !== undefined ? raw(row, 'traveler') : clean(`${raw(row, 'firstName')} ${raw(row, 'lastName')}`);
    if (!rawName) return; // a row with no name at all is not an arrival

    const [rawTime, rawDate] = [raw(row, 'time'), raw(row, 'date')];
    const fields = {
      traveler: displayName(rawName),
      phone: cell(row, 'phone'),
      airline: cell(row, 'airline'),
      flight: tidyFlight(cell(row, 'flight')),
      from: cell(row, 'from').toUpperCase(),
      to: cell(row, 'to').toUpperCase(),
      date: tidyDate(rawDate, eventYear, order),
      time: tidyTime(rawTime),
      pickup: cell(row, 'pickup'),
      notes: cell(row, 'notes'),
    };
    for (const name of Object.keys(fields)) if (fields[name] === '') fields[name] = null;

    const arrival = {
      id: `arr-${index + 1}`,
      line: index + 2, // the row's number in the file, counting the header
      sourceText: row.map(clean).join(' | '),
      fields,
      match: matchTraveler(rawName, people),
      problems: problemsOf(fields),
    };
    // what was typed but could not be read is kept, so the page can show it
    if (!fields.time && rawTime && !EMPTY.test(rawTime)) arrival.unread = { ...arrival.unread, time: rawTime };
    if (!fields.date && rawDate && !EMPTY.test(rawDate)) arrival.unread = { ...arrival.unread, date: rawDate };
    arrival.personId = arrival.match.kind === 'exact' ? arrival.match.candidateId : null;
    rows.push(arrival);
  });

  if (rows.length === 0) return { ok: false, error: 'no row names a traveler' };

  // the same traveler on two rows is a question, whichever row is right
  const seen = new Map();
  for (const row of rows) {
    const who = nameParts(row.fields.traveler).words.join(' ');
    seen.set(who, [...(seen.get(who) ?? []), row]);
  }
  for (const twins of seen.values()) if (twins.length > 1) for (const row of twins) row.listedTwice = true;

  for (const row of rows) row.status = statusOf(row);
  return { ok: true, arrivals: { fileName, rows } };
}

// The guide's people changed (someone was held back, taken back or
// renamed): match again every row no person has ruled on. Rows a person
// decided keep their decision.
export function rematchArrivals(arrivals, people = []) {
  if (!arrivals) return arrivals;
  const rows = arrivals.rows.map((row) => {
    if (row.decision && row.decision.decision !== 'corrected' && row.decision.decision !== 'held') return row;
    if (row.decision && row.personId) return row;
    const next = structuredClone(row);
    next.match = matchTraveler(next.original?.fields.traveler ?? next.fields.traveler, people);
    next.personId = next.match.kind === 'exact' ? next.match.candidateId : null;
    next.status = statusOf(next);
    return next;
  });
  return { ...arrivals, rows };
}

// ---------- decisions ----------

// A person rules on a row. Returns the changed row, or {error}.
//   approve    file it as it stands (a close name match is NOT linked)
//   same       the traveler is a guide person the rules suggested
//              (patch.personId picks one when there are several)
//   different  the traveler is someone else; file without a link
//   fix        change fields (patch), then file it; a name question still
//              open keeps it waiting
//   hold       keep it out of the phone file
//   reopen     take the decision back; a fix is undone with it
export function decideArrival(row, action, { patch = {}, now } = {}) {
  const next = structuredClone(row);
  const decided = (decision) => {
    next.decision = { decision, decidedAt: now };
    next.status = statusOf(next);
    return next;
  };

  if (action === 'reopen') {
    if (next.original) {
      next.fields = next.original.fields;
      next.problems = next.original.problems;
      if (next.original.unread) next.unread = next.original.unread;
      else delete next.unread;
      delete next.original;
    }
    delete next.decision;
    next.personId = next.match.kind === 'exact' ? next.match.candidateId : null;
    next.status = statusOf(next);
    return next;
  }
  if (action === 'hold') return decided('held');
  if (action === 'same') {
    const candidates = next.match.candidates ?? [];
    const chosen = patch.personId ?? next.match.candidateId;
    if (!chosen) return { error: 'the rules suggested no one for this traveler' };
    if (chosen !== next.match.candidateId && !candidates.some((c) => c.id === chosen)) {
      return { error: 'that person was not suggested for this traveler' };
    }
    next.personId = chosen;
    return decided('same-person');
  }
  if (action === 'different') {
    next.personId = null;
    return decided('different-person');
  }
  if (action === 'approve') return decided('approved');
  if (action === 'fix') {
    const original = { fields: structuredClone(next.fields), problems: [...next.problems], unread: next.unread && { ...next.unread } };
    for (const [name, value] of Object.entries(patch)) {
      if (!ARRIVAL_FIELDS.includes(name)) return { error: `"${name}" is not a field of an arrival` };
      const text = clean(value);
      if (text === '') next.fields[name] = null;
      else if (name === 'time') {
        const time = tidyTime(text);
        if (!time) return { error: `"${text}" is not a time` };
        next.fields.time = time;
      } else if (name === 'date') {
        if (!isCalendarDate(text)) return { error: `"${text}" is not a date` };
        next.fields.date = text;
      } else if (name === 'flight') next.fields.flight = tidyFlight(text);
      else next.fields[name] = text;
      // what the file said there no longer describes the row, once
      // something was typed in its place
      if (text !== '' && next.unread && name in next.unread) delete next.unread[name];
    }
    if (next.unread && Object.keys(next.unread).length === 0) delete next.unread;
    if (!next.fields.traveler) return { error: 'an arrival needs a traveler' };
    next.original ??= original;
    next.problems = problemsOf(next.fields);
    return decided('corrected');
  }
  return { error: `"${action}" is not something that can be done to an arrival` };
}

// ---------- reading a saved file ----------

const text = (value) => value === null || typeof value === 'string';

function validFields(fields) {
  if (typeof fields !== 'object' || fields === null) return false;
  if (typeof fields.traveler !== 'string' || clean(fields.traveler) === '') return false;
  if (!ARRIVAL_FIELDS.every((name) => text(fields[name] ?? null))) return false;
  if (fields.date != null && !isCalendarDate(fields.date)) return false;
  if (fields.time != null && tidyTime(fields.time) !== fields.time) return false;
  return true;
}

const pickFields = (fields) => Object.fromEntries(ARRIVAL_FIELDS.map((name) => [name, fields[name] ?? null]));

const pickUnread = (unread) => {
  if (typeof unread !== 'object' || unread === null) return undefined;
  const kept = {};
  for (const name of ['time', 'date']) if (typeof unread[name] === 'string') kept[name] = unread[name];
  return Object.keys(kept).length ? kept : undefined;
};

// One row from a file, rebuilt field by field, or null if it is not a row.
// Its problems and status are worked out again, never taken from the file.
function validRow(row) {
  if (typeof row !== 'object' || row === null || typeof row.id !== 'string' || !validFields(row.fields)) return null;
  const match = row.match;
  if (typeof match !== 'object' || match === null || !['exact', 'close', 'none'].includes(match.kind)) return null;
  if (!text(match.candidateId ?? null) || !text(match.candidateName ?? null)) return null;
  if ((match.kind === 'none') !== (match.candidateId == null)) return null;
  if (!text(row.personId ?? null)) return null;
  const candidates = Array.isArray(match.candidates)
    ? match.candidates.filter((c) => typeof c?.id === 'string' && typeof c?.name === 'string').map((c) => ({ id: c.id, name: c.name }))
    : match.candidateId
      ? [{ id: match.candidateId, name: match.candidateName ?? '' }]
      : [];

  const next = {
    id: row.id,
    line: Number.isInteger(row.line) ? row.line : 0,
    sourceText: typeof row.sourceText === 'string' ? row.sourceText : '',
    fields: pickFields(row.fields),
    match: { kind: match.kind, candidateId: match.candidateId ?? null, candidateName: match.candidateName ?? null, candidates },
    personId: row.personId ?? null,
  };
  next.problems = problemsOf(next.fields);
  const unread = pickUnread(row.unread);
  if (unread) next.unread = unread;
  if (row.listedTwice === true) next.listedTwice = true;

  if (row.decision !== undefined) {
    const decision = row.decision?.decision;
    if (!DECISIONS.includes(decision)) return null;
    next.decision = { decision, decidedAt: typeof row.decision.decidedAt === 'string' ? row.decision.decidedAt : null };
    if (row.original !== undefined) {
      if (!validFields(row.original?.fields)) return null;
      next.original = { fields: pickFields(row.original.fields), problems: problemsOf(row.original.fields) };
      const originalUnread = pickUnread(row.original.unread);
      if (originalUnread) next.original.unread = originalUnread;
    }
  }
  // a link is only ever to someone the rules suggested
  const suggested = next.personId === null || next.personId === next.match.candidateId || candidates.some((c) => c.id === next.personId);
  if (!suggested) return null;
  if (next.decision?.decision === 'same-person' && !next.personId) return null;
  if (!next.decision || next.decision.decision === 'different-person') {
    next.personId = !next.decision && next.match.kind === 'exact' ? next.match.candidateId : null;
  }
  next.status = statusOf(next);
  return next;
}

// An arrivals block from a file is kept only if every row has the expected
// shape and no two rows share an id.
export function validArrivals(arrivals) {
  if (typeof arrivals !== 'object' || arrivals === null || !Array.isArray(arrivals.rows)) return null;
  const rows = arrivals.rows.map(validRow);
  if (rows.includes(null)) return null;
  if (new Set(rows.map((row) => row.id)).size !== rows.length) return null;
  return { fileName: typeof arrivals.fileName === 'string' ? arrivals.fileName : 'manifest.csv', rows };
}

// ---------- reading it back ----------

// In, waiting or out, and who put it there: the rules, or you.
export function arrivalStanding(row) {
  if (row.status === 'auto-accepted') return { standing: 'in', by: 'rule' };
  if (row.status === 'accepted' || row.status === 'corrected') return { standing: 'in', by: 'you' };
  if (row.status === 'held' && row.decision) return { standing: 'out', by: 'you' };
  return { standing: 'waiting', by: null };
}

// The arrivals in the order a producer meets them: by day, then by time,
// with rows that have no day or time last. peopleById resolves the link.
export function arrivalsView(arrivals, peopleById = new Map()) {
  const rows = (arrivals?.rows ?? []).map((row) => {
    const minutes = row.fields.time ? clockMinutes(row.fields.time) : null;
    const person = row.personId ? peopleById.get(row.personId) ?? null : null;
    return { ...structuredClone(row), ...arrivalStanding(row), minutes, personName: person?.name ?? null };
  });
  const order = (row) => `${row.fields.date ?? '9999-99-99'} ${String(row.minutes ?? 9999).padStart(4, '0')}`;
  rows.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : a.line - b.line));
  const counts = { total: rows.length, byRule: 0, byYou: 0, waiting: 0, out: 0 };
  for (const row of rows) {
    if (row.standing === 'waiting') counts.waiting++;
    else if (row.standing === 'out') counts.out++;
    else if (row.by === 'rule') counts.byRule++;
    else counts.byYou++;
  }
  return { fileName: arrivals?.fileName ?? null, rows, counts };
}
