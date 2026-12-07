// Plain-language wording for the app view. The core speaks in codes and
// engineer terms (routeFlags, statuses, relationship kinds); this module
// says the same things the way an event producer would. Wording only — no
// rule lives here: every sentence restates a decision the core already made.

const TYPE_WORDS = {
  Session: 'Session',
  Person: 'Person',
  Location: 'Place',
  Organization: 'Organization',
  TimeSlot: 'Time',
};

const FIELD_WORDS = {
  title: 'Title',
  name: 'Name',
  time: 'Time',
  start: 'Starts',
  end: 'Ends',
  location: 'Place',
  affiliation: 'Organization',
  role: 'Role',
};

export const typeWord = (type) => TYPE_WORDS[type] ?? type;

export const fieldWord = (field) =>
  FIELD_WORDS[field] ?? field.charAt(0).toUpperCase() + field.slice(1).replace(/[-_]/g, ' ');

export const percent = (confidence) => `${Math.round(Number(confidence) * 100)}%`;

// The main value of an entity: its first field (title, name or start).
export const headline = (entity) => String(Object.values(entity?.fields ?? {})[0] ?? '');

// A relationship as a sentence: "Marcus Webb speaks at Closing Remarks".
export function linkSentence(rel, entityById) {
  const from = headline(entityById(rel.from)) || 'an unknown record';
  const to = headline(entityById(rel.to)) || 'an unknown record';
  if (rel.kind === 'speaks-at') return `${from} speaks at ${to}`;
  if (rel.kind === 'located-in') return `${to} is the place for ${from}`;
  if (rel.kind === 'scheduled-at') return `${from} starts at ${to}`;
  return `${from} — ${rel.kind} — ${to}`;
}

const list = (items) =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

// Why a record is where it is, one sentence per routing flag.
export function flagSentences(record) {
  const what = record.kind ? 'link' : typeWord(record.type).toLowerCase();
  return (record.routeFlags ?? []).map((flag) => {
    switch (flag.code) {
      case 'merged':
        return `The AI found this ${what} ${flag.count === 2 ? 'twice' : `${flag.count} times`} in the guide and merged the mentions into one record. Check that they really are the same ${what}.`;
      case 'qc-suspect':
        return flag.note
          ? `A second AI check, whose only job is to question the first draft, flagged this record. Its note, word for word: “${flag.note}”. Compare the record with the guide and decide.`
          : 'A second AI check, whose only job is to question the first draft, flagged this record. Compare it with the guide and decide.';
      case 'conflict':
        return `The guide gives conflicting details for ${list(flag.fields.map((f) => fieldWord(f).toLowerCase()))}. Both are kept below — choose the right one.`;
      case 'not-in-source':
        return `${list(flag.fields.map(fieldWord))} could not be found word for word in the guide. The AI may have reworded it or made it up.`;
      case 'cut-short':
        return `The AI may have cut this ${fieldWord(flag.field).toLowerCase()} short. In the guide, the line goes on: “${flag.rest}”`;
      case 'unchecked':
        return 'The second AI check gave no verdict on this record, so it was not filed without you.';
      case 'mid-confidence':
        return `The AI was ${percent(flag.confidence)} sure. You require ${percent(flag.threshold)} before it may file a record on its own.`;
      case 'low-confidence':
        return `The AI was only ${percent(flag.confidence)} sure, so it set this aside for you.`;
      case 'review-everything':
        return 'You chose to check every record yourself.';
      case 'confident': {
        const parts = [`it was ${percent(flag.confidence)} sure (you require ${percent(flag.threshold)})`];
        if (record.qc?.verdict === 'confirmed') parts.push('a second AI check agreed');
        if (!record.kind && record.grounding && record.grounding.ungrounded.length === 0) {
          parts.push('every value is found in the guide');
        }
        return `The AI filed this ${what} on its own: ${list(parts)}.`;
      }
      default:
        return record.routeReason ?? '';
    }
  });
}

const DECISION_WORDS = {
  approved: 'approved',
  corrected: 'fixed',
  held: 'held back',
  added: 'added',
};

export const decisionWord = (decision) => DECISION_WORDS[decision] ?? decision;

// The standing of a record as a short status label.
export function standingWord(standing, record) {
  if (standing.standing === 'waiting') {
    if (standing.waitingOn?.length && !standing.needsRuling) return 'Settles when you decide its record';
    return 'Waiting for you';
  }
  if (standing.standing === 'out') {
    if (standing.blockedBy?.length && !record?.decision) return 'Out — tied to a record you held back';
    return 'Held back by you';
  }
  if (standing.by === 'you') {
    const decision = record?.decision?.decision;
    if (decision === 'corrected') return 'Fixed by you';
    if (decision === 'added') return 'Added by you';
    return 'Approved by you';
  }
  return 'Filed by the AI';
}

// "3 approved, 1 fixed" from the decisions on record.
export function decisionTally(records) {
  const counts = {};
  for (const record of records) {
    const decision = record.decision?.decision;
    if (decision) counts[decision] = (counts[decision] ?? 0) + 1;
  }
  return ['approved', 'corrected', 'held', 'added']
    .filter((d) => counts[d])
    .map((d) => `${counts[d]} ${decisionWord(d)}`)
    .join(', ');
}

// A first guess at a session title for a guide line the AI drafted nothing
// for: the line with its leading time removed. A suggestion a person edits
// and confirms — it is never filed on its own.
export function suggestTitle(sourceText, timeText) {
  let line = String(sourceText ?? '').split('\n')[0].trim();
  if (timeText && line.toLowerCase().startsWith(String(timeText).toLowerCase())) {
    line = line.slice(String(timeText).length);
  }
  return line.replace(/^[\s\-–—:·|]+/, '').trim();
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// What to say beside the event date field. event is {date, setBy}.
export function eventDateNote(event) {
  if (event?.date && event.setBy === 'person') return 'Set by you.';
  if (event?.date) return 'Read from the guide. Change it if it is wrong.';
  if (event?.setBy === 'person') return 'No date set. Add one so the phone app knows the day.';
  return 'The guide names no date. Add it so the phone app knows the day.';
}

// ---------- arrivals (the flight manifest) ----------

// '2026-10-09' -> 'Fri, Oct 9'
export function dayWord(date) {
  if (!date) return 'No date';
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

// "UA 482 · SFO to ONT", or as much of it as the file gives.
export function flightWords(fields) {
  const route = fields.from && fields.to ? `${fields.from} to ${fields.to}` : fields.from ? `from ${fields.from}` : fields.to ? `to ${fields.to}` : '';
  const flight = [fields.airline, fields.flight].filter(Boolean).join(' ');
  return [flight, route].filter(Boolean).join(' · ');
}

// Why an arrival is waiting, one sentence per reason. row is a row from
// controller.getArrivals().
export function arrivalReasons(row) {
  const reasons = [];
  if (row.match.kind === 'close' && row.standing === 'waiting') {
    const names = (row.match.candidates?.length ? row.match.candidates : [{ name: row.match.candidateName }]).map((c) => c.name);
    reasons.push(
      names.length > 1
        ? `The file says “${row.fields.traveler}”. The guide has ${list(names)}. Which one is this?`
        : `The file says “${row.fields.traveler}”. The guide has ${names[0]}. Is this the same person?`,
    );
  }
  if (row.listedTwice && row.standing === 'waiting') reasons.push('This traveler is listed twice in the file. Check which row is right.');
  for (const code of row.problems) {
    if (code === 'no-name') reasons.push(`The traveler’s name reads “${row.fields.traveler}”, which is not a name.`);
    else if (code === 'no-time') {
      reasons.push(row.unread?.time ? `The arrival time reads “${row.unread.time}”, which is not a time.` : 'The file gives no arrival time.');
    } else if (code === 'no-date') {
      reasons.push(row.unread?.date ? `The arrival date reads “${row.unread.date}”, which could not be read as one date.` : 'The file gives no arrival date.');
    } else if (code === 'no-flight') reasons.push('The file gives no flight number.');
    else if (code === 'odd-flight') reasons.push(`“${row.fields.flight}” does not look like a flight number.`);
  }
  return reasons;
}

// The standing of an arrival as a short status label.
export function arrivalStandingWord(row) {
  if (row.standing === 'waiting') return 'Waiting for you';
  if (row.standing === 'out') return 'Held back by you';
  if (row.by === 'rule') return 'Filed by rule';
  const decision = row.decision?.decision;
  if (decision === 'corrected') return 'Fixed by you';
  if (decision === 'same-person') return 'Matched by you';
  return 'Approved by you';
}

// What to say under the Arrivals heading.
export function arrivalsSummary(counts) {
  if (!counts.total) {
    return 'Add the flight manifest and each traveler is matched to the people in this guide. A manifest is a table, so plain rules read it, not the AI. A row the rules are unsure of waits for you.';
  }
  const parts = [`${plural(counts.byRule, 'arrival')} filed by rule`];
  if (counts.byYou) parts.push(`${counts.byYou} decided by you`);
  if (counts.waiting) parts.push(`${counts.waiting} waiting for you`);
  if (counts.out) parts.push(`${counts.out} held back`);
  return `${parts.join(', ')}. Plain rules read this file, not the AI: a row is filed only when its date, time and flight all read cleanly, the traveler is listed once, and the name matches the guide exactly or not at all.`;
}

// ---------- inventory (deliveries, and what happens to items afterwards) ----------

const AFTER_WORDS = { return: 'Return', keep: 'Keep', clean: 'Clean', discard: 'Throw away' };
const KIND_WORDS = { rental: 'Rental', package: 'Package', owned: 'Ours' };

// 'discard' -> "Throw away"; nothing planned -> null.
export const afterWord = (plan) => AFTER_WORDS[plan] ?? null;
// 'rental' -> "Rental"; not said -> null.
export const kindWord = (kind) => KIND_WORDS[kind] ?? null;

// "150 × Folding chair", or just the item when there is no count.
export const itemWords = (fields) => (fields.quantity ? `${fields.quantity} × ${fields.item}` : fields.item);

// Why an inventory line is waiting, one sentence per reason. row is a row
// from controller.getInventory().
export function inventoryReasons(row) {
  const reasons = [];
  if (row.listedTwice && row.standing === 'waiting') {
    reasons.push('This item is listed twice for the same vendor and day. Check whether both rows are right or one is a repeat.');
  }
  for (const code of row.problems) {
    if (code === 'no-item') reasons.push(`The item reads “${row.fields.item}”, which is not an item.`);
    else if (code === 'odd-item') reasons.push(`“${row.fields.item}” looks like a charge or a total on the order, not something to count in. Hold it back if so.`);
    else if (code === 'no-quantity') reasons.push('The file gives no count, so nobody could tell whether it all arrived.');
    else if (code === 'odd-quantity') reasons.push(`The count reads “${row.unread?.quantity}”, which is not a number of items.`);
    else if (code === 'odd-after') {
      reasons.push(`After the event reads “${row.unread?.after}”. Is that return, keep, clean or throw away?`);
    } else if (code === 'odd-date') reasons.push(`The delivery date reads “${row.unread?.date}”, which could not be read as one date.`);
    else if (code === 'odd-time') reasons.push(`The delivery time reads “${row.unread?.time}”, which is not a time.`);
  }
  return reasons;
}

// The standing of an inventory line as a short status label.
export function inventoryStandingWord(row) {
  if (row.standing === 'waiting') return 'Waiting for you';
  if (row.standing === 'out') return 'Held back by you';
  if (row.by === 'rule') return 'Filed by rule';
  return row.decision?.decision === 'corrected' ? 'Fixed by you' : 'Approved by you';
}

// What to say under the Inventory heading.
export function inventorySummary(counts) {
  if (!counts.total) {
    return 'Add the list of what is being delivered: rental orders, packages, your own gear. The phone then checks each delivery in, item by item, and tracks what is returned, kept, cleaned or thrown away when the event ends. Plain rules read the list, not the AI.';
  }
  const parts = [`${plural(counts.byRule, 'item')} filed by rule`];
  if (counts.byYou) parts.push(`${counts.byYou} decided by you`);
  if (counts.waiting) parts.push(`${counts.waiting} waiting for you`);
  if (counts.out) parts.push(`${counts.out} held back`);
  return `${parts.join(', ')}, in ${plural(counts.deliveries, 'delivery', 'deliveries')}. Plain rules read this file, not the AI: a line is filed only when it has a count that reads as a number, is listed once, and nothing typed about its date, time or after-the-event plan was left unread.`;
}
