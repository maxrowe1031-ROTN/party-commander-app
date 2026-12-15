// Coverage: the guide, passage by passage, with the records drafted from
// each one — the answer to "did the crew skip anything?". A passage that is
// a heading says so (if heading-sized; see heading.js); a passage that should have produced records and did
// not is flagged, never hidden. Deterministic; reads state only.

import { sourcePassages } from './ground.js';
import { looksLikeHeading } from './heading.js';

export function buildCoverage({ chunks = [], entities = [] }) {
  return chunks.map((chunk) => {
    const recordIds = entities
      .filter((e) => sourcePassages(e, chunks).some((p) => p.chunkId === chunk.id))
      .map((e) => e.id);
    let note = null;
    if (recordIds.length === 0) note = chunk.classification === 'header' && looksLikeHeading(chunk.text) ? 'heading' : 'nothing-drafted';
    return { chunkId: chunk.id, text: chunk.text, classification: chunk.classification ?? null, recordIds, note };
  });
}
