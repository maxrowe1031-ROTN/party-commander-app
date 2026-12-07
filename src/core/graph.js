// The graph's supervision view: for every record, is it IN the graph, WAITING
// on a person, or OUT — and who put it there. This is the single definition
// of "what entered the graph" that the app, the run of show and the counts
// all read.
//
// Rules:
// - auto-accepted          -> in, by the AI (under the thresholds a person set)
// - accepted / corrected   -> in, by you
// - in-review, or held by confidence alone -> waiting (no person has ruled)
// - held by a person       -> out, by you
// - a relationship is only in when it and BOTH its ends are in: a link to a
//   record that is waiting waits with it; a link to a record that is out (or
//   missing) is out. Nothing has to be re-decided — the link follows its ends.

// A record's standing on its own status, before its links are considered.
export function ownStanding(record) {
  if (record.status === 'auto-accepted') return { standing: 'in', by: 'ai' };
  if (record.status === 'accepted' || record.status === 'corrected') return { standing: 'in', by: 'you' };
  if (record.status === 'held' && record.decision) return { standing: 'out', by: 'you' };
  return { standing: 'waiting', by: null };
}

export function graphView({ entities = [], relationships = [] }) {
  const standing = {};
  const counts = {
    entities: { total: entities.length, byAI: 0, byYou: 0, waiting: 0, out: 0 },
    relationships: { total: relationships.length, in: 0, waiting: 0, out: 0 },
  };

  for (const entity of entities) {
    const own = ownStanding(entity);
    standing[entity.id] = { ...own, waitingOn: [], blockedBy: [] };
    if (own.standing === 'waiting') counts.entities.waiting++;
    else if (own.standing === 'out') counts.entities.out++;
    else if (own.by === 'ai') counts.entities.byAI++;
    else counts.entities.byYou++;
  }

  for (const rel of relationships) {
    const own = ownStanding(rel);
    const ends = [rel.from, rel.to];
    const blockedBy = ends.filter((id) => !standing[id] || standing[id].standing === 'out');
    const waitingOn = ends.filter((id) => standing[id]?.standing === 'waiting');

    let result = own.standing;
    if (result !== 'out') {
      if (blockedBy.length > 0) result = 'out';
      else if (waitingOn.length > 0) result = 'waiting';
    }
    // needsRuling: the link itself is undecided and was not auto-accepted, so
    // deciding its ends is not enough — a person must rule on the link too
    standing[rel.id] = { standing: result, by: own.by, waitingOn, blockedBy, needsRuling: own.standing === 'waiting' };
    counts.relationships[result]++;
  }

  return { standing, counts };
}
