// Which day of a multi-day guide each session (and each time with no
// session) belongs to. Deterministic: no AI reads this.
//
// A guide that runs over several days says so with day headings
// ("THURSDAY, MARCH 11", "Friday 12 March"). Everything after a heading
// belongs to that day until the next one. A time written with its own
// weekday ("Fri 3pm", "Thursday, 4:15 PM") goes to that weekday instead:
// that is how a speaker index or a late-changes page names a session.
//
// A guide with fewer than two day headings is a one-day guide: nothing is
// returned, and the event date alone places everything, as before.

import { isCalendarDate } from './event-date.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WEEKDAY = '(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues|tue|wed|thurs|thur|thu|fri|sat)';
const MONTH = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)';

const HEADING = new RegExp(`^\\s*${WEEKDAY}\\.?,?\\s+(.*)$`, 'i');
const MONTH_DAY = new RegExp(`^${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s*((?:19|20)\\d{2}))?`, 'i');
const DAY_MONTH = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH}\\b\\.?(?:,?\\s*((?:19|20)\\d{2}))?`, 'i');
const WEEKDAY_ANYWHERE = new RegExp(`\\b${WEEKDAY}\\b`, 'gi');

const pad = (n) => String(n).padStart(2, '0');
const monthOf = (word) => MONTHS.indexOf(word.toLowerCase().slice(0, 3)) + 1;
const weekdayOf = (word) => WEEKDAYS.indexOf(word.toLowerCase().slice(0, 3));
const weekdayOfDate = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();
const dayNumber = (iso) => Date.parse(`${iso}T12:00:00Z`) / 86400000;

// "WEDNESDAY, MARCH 10 — ARRIVAL DAY" or "Friday 12 March" -> '2027-03-10'.
// Only a short line that starts with a weekday, goes straight on to a date,
// and ends there or after a dash, colon, comma, slash or bullet: "Friday,
// March 12 is when tickets go on sale" is a sentence, not a heading.
export function dayHeading(line, year) {
  const text = String(line ?? '').trim();
  if (text.length > 100) return null;
  const m = HEADING.exec(text);
  if (!m) return null;
  const rest = m[2].trim();
  let month;
  let day;
  let written;
  const md = MONTH_DAY.exec(rest);
  const dm = md ? null : DAY_MONTH.exec(rest);
  if (md) [month, day, written] = [monthOf(md[1]), Number(md[2]), md[3]];
  else if (dm) [month, day, written] = [monthOf(dm[2]), Number(dm[1]), dm[3]];
  else return null;
  const after = rest.slice((md ?? dm)[0].length).trim();
  if (after && !/^[-–—:|·•/,(]/.test(after)) return null;
  const iso = `${written ?? year}-${pad(month)}-${pad(day)}`;
  return isCalendarDate(iso) ? iso : null;
}

// The one weekday a time names ("Fri 3pm"), as 0 (Sunday) to 6, else null.
function weekdayNamed(text) {
  const named = new Set([...String(text ?? '').matchAll(WEEKDAY_ANYWHERE)].map((m) => weekdayOf(m[1])));
  return named.size === 1 ? [...named][0] : null;
}

// {[recordId]: 'YYYY-MM-DD'} for the sessions and times of a multi-day
// guide; {} for a one-day guide.
export function recordDays({ chunks = [], entities = [], event = null, corrections = [] } = {}) {
  const year = Number(String(event?.date ?? '').slice(0, 4)) || new Date().getUTCFullYear();

  // The day in force at the start of each passage, and any heading inside it.
  const dayAtStart = new Map();
  const headingsIn = new Map();
  let current = null;
  for (const chunk of chunks) {
    const lines = String(chunk.text ?? '').split('\n');
    const found = [];
    let offset = 0;
    for (const line of lines) {
      const date = dayHeading(line, year);
      if (date) found.push({ at: offset, date });
      offset += line.length + 1;
    }
    // A heading on the passage's first line governs all of it.
    if (found[0]?.at === 0) current = found[0].date;
    dayAtStart.set(chunk.id, current);
    headingsIn.set(chunk.id, found);
    if (found.length) current = found.at(-1).date;
  }

  // Near the event date when there is one: a heading weeks away is not a
  // day of this event.
  const near = (date) => !event?.date || Math.abs(dayNumber(date) - dayNumber(event.date)) <= 13;
  const allDays = [...new Set([...headingsIn.values()].flat().map((h) => h.date))].filter(near).sort();
  if (allDays.length < 2) return {};

  // A weekday goes to the guide's own day of that name.
  const byWeekday = new Map();
  for (const date of allDays) if (!byWeekday.has(weekdayOfDate(date))) byWeekday.set(weekdayOfDate(date), date);
  // Days outside the guide's span are ignored: "Updated Tuesday, March 9" is
  // the date a page was printed, not a day of the event.
  const first = dayNumber(allDays[0]);
  const inSpan = (date) => date && dayNumber(date) - first <= 13;

  // What the AI first drafted, before a person corrected it: that is the
  // wording the guide itself uses.
  const asDrafted = (entity, field) =>
    corrections.find((c) => c.recordId === entity.id && c.field === field)?.aiValue ?? entity.fields?.[field];
  // Where the last record found a given text in a passage, so two "12:00 PM"
  // on either side of a heading are read in order.
  const cursor = new Map();

  const days = {};
  for (const entity of entities) {
    if (entity.type !== 'Session' && entity.type !== 'TimeSlot') continue;
    const timeText = entity.type === 'Session' ? entity.fields?.time : entity.fields?.start;
    const weekday = weekdayNamed(timeText);
    if (weekday !== null && byWeekday.has(weekday)) {
      days[entity.id] = byWeekday.get(weekday);
      continue;
    }
    const chunkId = entity.provenance?.chunkId;
    if (!chunkId || !dayAtStart.has(chunkId)) continue;
    let date = dayAtStart.get(chunkId);
    // A heading partway down the passage counts for what comes after it.
    const inside = headingsIn.get(chunkId).filter((h) => h.at > 0);
    if (inside.length) {
      const text = String(chunks.find((c) => c.id === chunkId)?.text ?? '').toLowerCase();
      const name = String(asDrafted(entity, entity.type === 'Session' ? 'title' : 'start') ?? '').toLowerCase();
      const key = `${chunkId}\n${name}`;
      const at = name ? text.indexOf(name, cursor.get(key) ?? 0) : -1;
      if (at >= 0) {
        cursor.set(key, at + 1);
        for (const h of inside) if (at > h.at) date = h.date;
      }
    }
    if (inSpan(date) && near(date)) days[entity.id] = date;
  }
  return days;
}
