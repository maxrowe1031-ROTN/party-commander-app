// Relate stage agent: chunk + its entities in -> validated relationship
// records out. Endpoint ids are validated against the entities actually
// offered, so a hallucinated id is a contract failure, not a graph edge.
//
// Why this stage is LLM-backed while normalize/dedupe are deterministic:
// deciding that "Led by: Sofia Almeida" makes Sofia speak-at the workshop is
// reading, not arithmetic — see docs/design.md (Architecture).

import { validateRelateResponse } from './schema.js';
import { routeByConfidence } from './route.js';
import { runStageLadder } from './stage-runner.js';
import {
  RELATE_PROMPT_VERSION,
  buildRelateMessages,
  appendRepair,
} from './prompts.js';

export async function relateChunk(chunk, entities, { provider, thresholds } = {}) {
  // One entity can't relate to anything; skip the call entirely.
  if (entities.length < 2) {
    return {
      relationships: [],
      issues: [],
      trace: { stage: 'relate', promptVersion: RELATE_PROMPT_VERSION, attempts: 0 },
    };
  }

  const base = buildRelateMessages(chunk, entities);
  const { parsed, issues, trace } = await runStageLadder({
    chunk,
    stage: 'relate',
    promptVersion: RELATE_PROMPT_VERSION,
    provider,
    buildMessages: () => base,
    buildRepairMessages: (raw, errors) => appendRepair(base, raw, errors),
    validate: (response) => validateRelateResponse(response, { entities }),
  });

  const relationships = (parsed?.relationships ?? []).map((item, i) => ({
    id: `${chunk.id}-r${i + 1}`,
    kind: item.kind,
    from: item.from,
    to: item.to,
    confidence: item.confidence,
    provenance: {
      sourceId: chunk.sourceId,
      chunkId: chunk.id,
      originalSourceText: chunk.text,
    },
    promptVersion: RELATE_PROMPT_VERSION,
    status: routeByConfidence(item.confidence, thresholds),
  }));

  return { relationships, issues, trace };
}
