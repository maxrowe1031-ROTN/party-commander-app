// Inventory list: what is being delivered to the event (rental orders,
// packages), how many of each item to expect, and what happens to each item
// when the event ends (return, keep, clean, throw away). Read by plain rules;
// no AI reads this. The same trust rule as the flight manifest applies. A
// line the rules are sure of is filed "by rule". A line they are not sure of
// waits for a person:
//   - no count that can be read (so nobody could tell if it all arrived)
//   - an after-the-event word, a date or a time that cannot be read
//   - the same item from the same vendor listed twice
// One row of the file is one item. The phone groups items into deliveries.

import { parseCSVRows } from './csv.js';
import { isCalendarDate } from './event-date.js';
import { clean, EMPTY, mapColumns, tidyTime, tidyDate, dateOrder, clockMinutes } from './manifest.js';

// Which column is which, by the header words, surest first.
const COLUMNS = {
  source: ['vendor', 'supplier', 'rental company', 'company', 'sender', 'shipper', 'from', 'source'],
  kind: ['type', 'kind', 'category'],
  item: ['item', 'item name', 'product', 'equipment', 'contents'],
  description: ['description', 'item description', 'desc'],
  quantity: ['qty', 'quantity', 'qty ordered', 'quantity ordered', 'qty needed', 'quantity needed', 'qty required', 'ordered', 'count', 'units', 'pieces'],
  date: ['delivery date', 'deliver on', 'arrival date', 'arrives on', 'date', 'day'],
  time: ['delivery time', 'delivery window', 'arrival time', 'window', 'eta', 'time'],
  deliverTo: ['deliver to', 'delivery location', 'drop off', 'drop', 'location', 'room', 'where'],
  after: ['after event', 'after the event', 'after', 'disposition', 'end of event', 'strike', 'load out', 'wrap'],
  tracking: ['tracking', 'tracking number', 'tracking #', 'order number', 'order #', 'order', 'po', 'reference', 'ref'],
  to: ['to', 'until', 'end'],
  contact: ['contact', 'contact name', 'rep', 'driver'],
  phone: ['contact phone', 'phone', 'phone number', 'mobile', 'cell'],
  notes: ['notes', 'note', 'comments', 'remarks'],
};

export const INVENTORY_FIELDS = [
  'source', 'kind', 'item', 'quantity', 'date', 'time', 'deliverTo', 'after', 'tracking', 'contact', 'phone', 'notes',
];

// What can happen to an item when the event ends.
export const AFTER_PLANS = ['return', 'keep', 'clean', 'discard'];
// What a line is: rented, shipped in a package, or the team's own.
export const KINDS = ['rental', 'package', 'owned'];

const words = (value) => clean(value).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();

const AFTER_WORDS = {
  return: ['return', 'returns', 'returned', 'return to vendor', 'rental return', 'send back', 'ship back', 'goes back',
    'back to vendor', 'vendor pickup', 'vendor picks up', 'pickup', 'pick up'],
  keep: ['keep', 'keeps', 'kept', 'store', 'storage', 'save', 'ours', 'take home', 'back to office', 'office'],
  clean: ['clean', 'wash', 'launder', 'laundry', 'wipe down', 'clean and keep', 'clean and store', 'wash and keep'],
  discard: ['throw away', 'throw out', 'trash', 'toss', 'discard', 'dispose', 'recycle', 'compost', 'garbage'],
};

const KIND_WORDS = {
  rental: ['rental', 'rentals', 'rented', 'rent', 'hire', 'hired'],
  package: ['package', 'parcel', 'shipment', 'shipped', 'shipping', 'box', 'courier', 'mail', 'fedex', 'ups', 'usps', 'dhl'],
  owned: ['owned', 'ours', 'own', 'in house', 'purchase', 'purchased', 'bought'],
};

const lookup = (table) => (raw) => {
  if (String(raw ?? '').includes('?')) return null; // "return?" is a question, not a plan
  const text = words(raw);
  for (const [name, list] of Object.entries(table)) if (list.includes(text)) return name;
  return null;
};

// "Return to vendor" -> 'return', "Recycle" -> 'discard'; anything the rules
// do not know ("ask Dana", "clean and return") is null, never a guess.
export const tidyAfter = lookup(AFTER_WORDS);
// "Rental" -> 'rental', "FedEx" -> 'package', else null.
export const tidyKind = lookup(KIND_WORDS);

// "12", "x12", "12 ea", "12 pcs" -> 12. A count has to be a whole number
// above zero: "2 cases", "a few" and "0" are not counts.
export function tidyQuantity(raw) {
  const m = /^(?:x\s*)?(\d{1,5})(?:\s*(?:x|ea|each|pcs?|pieces?|units?|ct))?\.?$/i.exec(clean(raw));
  if (!m) return null;
  const count = Number(m[1]);
  return count > 0 ? count : null;
}

// ---------- rows ----------

const UNREAD = ['quantity', 'after', 'date', 'time'];

// A row of an order that is a charge or a sum, not something to count in.
const CHARGE = /^(sub ?total|grand total|total|sales tax|tax|delivery (fee|charge)|pick ?up (fee|charge)|damage waiver|deposit|discount|balance( due)?|fee)\b/i;
// A stock code where the item's name should be: "CH-100", "SKU4471".
const CODE = /^(?=\S*\d)[A-Za-z0-9][A-Za-z0-9._\/#-]*$/;

// The same item from the same vendor on the same day, on two lines, is a
// question. A line is compared as the file had it, before any fix.
function markTwins(rows) {
  const seen = new Map();
  for (const row of rows) {
    const fields = row.original?.fields ?? row.fields;
    const what = `${words(fields.source)}|${words(fields.item)}|${fields.date ?? ''}`;
    seen.set(what, [...(seen.get(what) ?? []), row]);
  }
  for (const twins of seen.values()) {
    for (const row of twins) {
      if (twins.length > 1) row.listedTwice = true;
      else delete row.listedTwice;
    }
  }
}

// What is wrong with a line, as short codes the page turns into sentences.
// unread: what the file said in a cell the rules could not read.
export function problemsOf(fields, unread = {}) {
  const problems = [];
  if (EMPTY.test(clean(fields.item))) problems.push('no-item');
  else if (CHARGE.test(clean(fields.item))) problems.push('odd-item');
  if (fields.quantity == null) problems.push(unread.quantity ? 'odd-quantity' : 'no-quantity');
  if (fields.after == null && unread.after) problems.push('odd-after');
  if (fields.date == null && unread.date) problems.push('odd-date');
  if (fields.time == null && unread.time) problems.push('odd-time');
  return problems;
}

const DECISIONS = ['approved', 'corrected', 'held'];

// A line's status, worked out from the line itself, never from a file.
export function statusOf(row) {
  const decision = row.decision?.decision;
  if (decision === 'held') return 'held';
  if (decision === 'corrected') return 'corrected';
  if (decision) return 'accepted';
  return row.problems.length > 0 || row.listedTwice ? 'in-review' : 'auto-accepted';
}

// Reads an inventory list. eventYear fills in a date written without one.
// Returns {ok, inventory: {fileName, rows}} or {ok: false, error}.
export function readInventory(csvText, { eventYear, fileName = 'inventory.csv' } = {}) {
  const text = String(csvText ?? '').replace(/^﻿/, '');
  const table = parseCSVRows(text).filter((row) => row.some((cell) => clean(cell) !== ''));
  if (table.length < 2) return { ok: false, error: 'the file has no rows under its header' };

  const columns = mapColumns(table[0], COLUMNS);
  // "From" beside "To" is a time window, not who it comes from
  if (columns.to !== undefined && words(table[0][columns.source]) === 'from') delete columns.source;
  // with only a description column, that is the item
  if (columns.item === undefined && columns.description !== undefined) {
    columns.item = columns.description;
    delete columns.description;
  }
  if (columns.item === undefined) return { ok: false, error: 'no column for the item was found' };
  // an order or PO number is not a shipping label: only a tracking column
  // says the line comes as a package
  const shipped = columns.tracking !== undefined && /track/.test(words(table[0][columns.tracking]));
  if (columns.quantity === undefined && columns.source === undefined) {
    return { ok: false, error: 'no column for a count or a vendor was found' };
  }

  const raw = (row, field) => (columns[field] === undefined ? '' : clean(row[columns[field]]));
  const cell = (row, field) => (EMPTY.test(raw(row, field)) ? '' : raw(row, field));
  const order = dateOrder(table.slice(1).map((row) => raw(row, 'date')));

  const rows = [];
  table.slice(1).forEach((row, index) => {
    // beside a description, an item cell holding a stock code is not the name
    const described = raw(row, 'description');
    const rawItem = described && (!raw(row, 'item') || CODE.test(raw(row, 'item'))) ? described : raw(row, 'item');
    if (!rawItem) return; // a row that names no item is not an inventory line

    const typed = { quantity: cell(row, 'quantity'), after: cell(row, 'after'), date: cell(row, 'date'), time: cell(row, 'time') };
    const kind = tidyKind(cell(row, 'kind')) ?? (shipped && cell(row, 'tracking') && !cell(row, 'kind') ? 'package' : null);
    const fields = {
      source: cell(row, 'source'),
      kind,
      item: rawItem,
      quantity: tidyQuantity(typed.quantity),
      date: tidyDate(typed.date, eventYear, order),
      time: tidyTime(typed.time),
      deliverTo: cell(row, 'deliverTo'),
      // a rental with nothing written goes back: that is what a rental is.
      // "TBD" or "?" is something written, so it stays undecided
      after: tidyAfter(typed.after) ?? (kind === 'rental' && raw(row, 'after') === '' ? 'return' : null),
      tracking: cell(row, 'tracking'),
      contact: cell(row, 'contact'),
      phone: cell(row, 'phone'),
      notes: cell(row, 'notes'),
    };
    for (const name of Object.keys(fields)) if (fields[name] === '') fields[name] = null;

    const line = {
      id: `inv-${index + 1}`,
      line: index + 2, // the row's number in the file, counting the header
      sourceText: row.map(clean).join(' | '),
      fields,
    };
    // what was typed but could not be read is kept, so the page can show it
    const unread = {};
    for (const name of UNREAD) if (fields[name] == null && typed[name]) unread[name] = typed[name];
    if (Object.keys(unread).length > 0) line.unread = unread;
    line.problems = problemsOf(fields, unread);
    rows.push(line);
  });

  if (rows.length === 0) return { ok: false, error: 'no row names an item' };

  markTwins(rows);
  for (const row of rows) row.status = statusOf(row);
  return { ok: true, inventory: { fileName, rows } };
}

// ---------- decisions ----------

// A person rules on a line. Returns the changed line, or {error}.
//   approve  file it as it stands
//   fix      change fields (patch), then file it
//   hold     keep it out of the phone file
//   reopen   take the decision back; a fix is undone with it
export function decideInventory(row, action, { patch = {}, now } = {}) {
  const next = structuredClone(row);
  const decided = (decision) => {
    next.decision = { decision, decidedAt: now };
    next.status = statusOf(next);
    return next;
  };

  if (action === 'reopen') {
    if (next.original) {
      next.fields = next.original.fields;
      if (next.original.unread) next.unread = next.original.unread;
      else delete next.unread;
      next.problems = problemsOf(next.fields, next.unread);
      delete next.original;
    }
    delete next.decision;
    next.status = statusOf(next);
    return next;
  }
  if (action === 'hold') return decided('held');
  if (action === 'approve') return decided('approved');
  if (action === 'fix') {
    const original = { fields: structuredClone(next.fields), unread: next.unread && { ...next.unread } };
    for (const [name, value] of Object.entries(patch)) {
      if (!INVENTORY_FIELDS.includes(name)) return { error: `"${name}" is not a field of an inventory line` };
      const text = clean(value);
      if (text === '') next.fields[name] = null;
      else if (name === 'quantity') {
        const count = tidyQuantity(text);
        if (!count) return { error: `"${text}" is not a count` };
        next.fields.quantity = count;
      } else if (name === 'after') {
        const plan = AFTER_PLANS.includes(text) ? text : tidyAfter(text);
        if (!plan) return { error: `"${text}" is not one of return, keep, clean or throw away` };
        next.fields.after = plan;
      } else if (name === 'kind') {
        const kind = KINDS.includes(text) ? text : tidyKind(text);
        if (!kind) return { error: `"${text}" is not one of rental, package or owned` };
        next.fields.kind = kind;
      } else if (name === 'time') {
        const time = tidyTime(text);
        if (!time) return { error: `"${text}" is not a time` };
        next.fields.time = time;
      } else if (name === 'date') {
        if (!isCalendarDate(text)) return { error: `"${text}" is not a date` };
        next.fields.date = text;
      } else next.fields[name] = text;
      // what the file said there no longer describes the line, once
      // something was typed in its place
      if (text !== '' && next.unread && name in next.unread) delete next.unread[name];
    }
    if (next.unread && Object.keys(next.unread).length === 0) delete next.unread;
    if (!next.fields.item) return { error: 'an inventory line needs an item' };
    next.problems = problemsOf(next.fields, next.unread);
    // saved with nothing changed: the person looked and let it stand
    const before = row.original ?? original;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (same(next.fields, before.fields)) {
      delete next.original;
      if (before.unread) next.unread = before.unread;
      else delete next.unread;
      next.problems = problemsOf(next.fields, next.unread);
      return decided('approved');
    }
    next.original ??= original;
    return decided('corrected');
  }
  return { error: `"${action}" is not something that can be done to an inventory line` };
}

// ---------- reading a saved file ----------

const text = (value) => value === null || typeof value === 'string';

function validFields(fields) {
  if (typeof fields !== 'object' || fields === null) return false;
  if (typeof fields.item !== 'string' || clean(fields.item) === '') return false;
  const quantity = fields.quantity ?? null;
  if (quantity !== null && !(Number.isInteger(quantity) && quantity > 0 && quantity < 100000)) return false;
  if (!INVENTORY_FIELDS.every((name) => name === 'quantity' || text(fields[name] ?? null))) return false;
  if (fields.kind != null && !KINDS.includes(fields.kind)) return false;
  if (fields.after != null && !AFTER_PLANS.includes(fields.after)) return false;
  if (fields.date != null && !isCalendarDate(fields.date)) return false;
  if (fields.time != null && tidyTime(fields.time) !== fields.time) return false;
  return true;
}

const pickFields = (fields) => Object.fromEntries(INVENTORY_FIELDS.map((name) => [name, fields[name] ?? null]));

// Only what the file said about a cell that is still empty is kept.
const pickUnread = (unread, fields) => {
  if (typeof unread !== 'object' || unread === null) return undefined;
  const kept = {};
  for (const name of UNREAD) if (typeof unread[name] === 'string' && fields[name] == null) kept[name] = unread[name];
  return Object.keys(kept).length ? kept : undefined;
};

// One line from a file, rebuilt field by field, or null if it is not a
// line. Its problems and status are worked out again, never taken as read.
function validRow(row) {
  if (typeof row !== 'object' || row === null || typeof row.id !== 'string' || !validFields(row.fields)) return null;
  const next = {
    id: row.id,
    line: Number.isInteger(row.line) ? row.line : 0,
    sourceText: typeof row.sourceText === 'string' ? row.sourceText : '',
    fields: pickFields(row.fields),
  };
  const unread = pickUnread(row.unread, next.fields);
  if (unread) next.unread = unread;
  next.problems = problemsOf(next.fields, unread);

  if (row.decision !== undefined) {
    const decision = row.decision?.decision;
    if (!DECISIONS.includes(decision)) return null;
    next.decision = { decision, decidedAt: typeof row.decision.decidedAt === 'string' ? row.decision.decidedAt : null };
    if (row.original !== undefined) {
      if (!validFields(row.original?.fields)) return null;
      next.original = { fields: pickFields(row.original.fields) };
      const originalUnread = pickUnread(row.original.unread, next.original.fields);
      if (originalUnread) next.original.unread = originalUnread;
    }
  }
  next.status = statusOf(next);
  return next;
}

// An inventory block from a file is kept only if every line has the
// expected shape and no two lines share an id.
export function validInventory(inventory) {
  if (typeof inventory !== 'object' || inventory === null || !Array.isArray(inventory.rows)) return null;
  const rows = inventory.rows.map(validRow);
  if (rows.includes(null)) return null;
  if (new Set(rows.map((row) => row.id)).size !== rows.length) return null;
  // listed twice is worked out again too, never taken from the file
  markTwins(rows);
  for (const row of rows) row.status = statusOf(row);
  return { fileName: typeof inventory.fileName === 'string' ? inventory.fileName : 'inventory.csv', rows };
}

// ---------- reading it back ----------

// In, waiting or out, and who put it there: the rules, or you.
export function inventoryStanding(row) {
  if (row.status === 'auto-accepted') return { standing: 'in', by: 'rule' };
  if (row.status === 'accepted' || row.status === 'corrected') return { standing: 'in', by: 'you' };
  if (row.status === 'held' && row.decision) return { standing: 'out', by: 'you' };
  return { standing: 'waiting', by: null };
}

// The lines in the order they arrive: by day, by time, then by vendor, with
// lines that have no day last. Counts say how the lines stand and how many
// deliveries (one vendor on one day) the lines that are in make up.
export function inventoryView(inventory) {
  const rows = (inventory?.rows ?? []).map((row) => {
    const minutes = row.fields.time ? clockMinutes(row.fields.time) : null;
    return { ...structuredClone(row), ...inventoryStanding(row), minutes };
  });
  const order = (row) =>
    `${row.fields.date ?? '9999-99-99'} ${String(row.minutes ?? 9999).padStart(4, '0')} ${words(row.fields.source) || '~'}`;
  rows.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : a.line - b.line));
  const counts = { total: rows.length, byRule: 0, byYou: 0, waiting: 0, out: 0, deliveries: 0 };
  const deliveries = new Set();
  for (const row of rows) {
    if (row.standing === 'waiting') counts.waiting++;
    else if (row.standing === 'out') counts.out++;
    else if (row.by === 'rule') counts.byRule++;
    else counts.byYou++;
    // the team's own gear, with no vendor and no day, is not a delivery
    const delivered = row.fields.source || row.fields.date;
    if (row.standing !== 'out' && delivered) deliveries.add(`${words(row.fields.source)}|${row.fields.date ?? ''}|${row.fields.time ?? ''}`);
  }
  counts.deliveries = deliveries.size;
  return { fileName: inventory?.fileName ?? null, rows, counts };
}
