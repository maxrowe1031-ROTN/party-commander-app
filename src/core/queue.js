// Queue derivation: one QueueItem per record, derived from record state.
// The queue is a view of the graph's supervision state — decisions live on
// the records; the queue never holds truth of its own.

const ROUTE_BY_STATUS = {
  'auto-accepted': 'auto-accept',
  'in-review': 'review',
  held: 'hold',
  accepted: 'review',
  corrected: 'review',
};

function toItem(record, recordKind) {
  return {
    recordId: record.id,
    recordKind,
    route: ROUTE_BY_STATUS[record.status],
    reason: record.routeReason ?? '',
    flags: record.routeFlags ?? [],
    decision: record.decision?.decision ?? null,
    decidedAt: record.decision?.decidedAt ?? null,
  };
}

export function buildQueue({ entities, relationships }) {
  return [
    ...entities.map((e) => toItem(e, 'entity')),
    ...relationships.map((r) => toItem(r, 'relationship')),
  ];
}
