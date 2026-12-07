// The calendar day the event is on, read from the guide's own words.
// Deterministic: no AI reads this. It is a best effort that a person can
// correct, and the run records who set it. The phone app reads the same
// field, so it does not have to guess the day a second time.

const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june', 'july',
  'august', 'september', 'october', 'november', 'december',
];

const DATE_WORDS =
  /\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:(?:,\s*|\s+)((?:19|20)\d{2}))?/g;

// A year that is not written beside the date counts only if it is close to
// the year the guide was read, so "Est. 2009" or "Room 2045" is not taken
// for the event's year.
function yearNamedIn(text, fallbackYear) {
  for (const m of String(text ?? '').matchAll(/\b(20\d{2})\b/g)) {
    const year = Number(m[1]);
    if (year >= fallbackYear - 1 && year <= fallbackYear + 2) return year;
  }
  return null;
}

const pad = (n, width = 2) => String(n).padStart(width, '0');

// True for 'YYYY-MM-DD' naming a day that exists (so not February 30), in a
// year an event could be in (so not year 26 from a half-typed field).
export function isCalendarDate(value) {
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (year < 1900 || year > 2100) return false;
  const made = new Date(Date.UTC(year, month - 1, day));
  return made.getUTCFullYear() === year && made.getUTCMonth() === month - 1 && made.getUTCDate() === day;
}

// "Saturday, October 10" -> '2026-10-10'. The year is the one beside the
// date, else a nearby year named in the same text, else fallbackYear. The
// first date that names a real day wins, so "February 30" is passed over.
export function findDateIn(text, fallbackYear) {
  const lower = String(text ?? '').toLowerCase();
  for (const m of lower.matchAll(DATE_WORDS)) {
    const month = MONTHS.findIndex((name) => name.startsWith(m[1].slice(0, 3))) + 1;
    const year = Number(m[3] ?? yearNamedIn(lower, fallbackYear) ?? fallbackYear);
    const date = `${pad(year, 4)}-${pad(month)}-${pad(Number(m[2]))}`;
    if (isCalendarDate(date)) return date;
  }
  return null;
}

// Headings first, where a guide states its date, and only then anywhere in
// the text, so "RSVP by September 1" in the body does not win.
export function findEventDate({ source, chunks = [] }, fallbackYear) {
  const text = source?.text ?? '';
  const year = yearNamedIn(text, fallbackYear) ?? fallbackYear;
  const headings = chunks
    .filter((chunk) => chunk.classification === 'header')
    .map((chunk) => chunk.text)
    .join('\n');
  return findDateIn(headings, year) ?? findDateIn(text, year);
}

// The event block a run carries: {date: 'YYYY-MM-DD' | null, setBy}.
// setBy is 'guide' (read from the text), 'person' (typed in) or null.
export function readEvent(run, fallbackYear) {
  const date = findEventDate(run, fallbackYear);
  return { date, setBy: date ? 'guide' : null };
}

// An event block from a file is kept only if it is well formed.
export function validEvent(event) {
  if (typeof event !== 'object' || event === null) return null;
  if (event.date === null && event.setBy === 'person') return { date: null, setBy: 'person' };
  if (!isCalendarDate(event.date)) return null;
  return { date: event.date, setBy: event.setBy === 'person' ? 'person' : 'guide' };
}
