// Extraction stage agent: chunk in -> validated entities + issues out.
// Contract (locked decision, docs/design.md): every AI response is
// schema-validated; on failure one repair attempt; then an issue — never a
// crash. Every entity carries provenance, confidence, and promptVersion.

import { validateExtractionResponse } from './schema.js';
import { routeByConfidence } from './route.js';
import { runStageLadder } from './stage-runner.js';
import {
  PROMPT_VERSION,
  buildExtractionMessages,
  buildRepairMessages,
} from './prompts.js';

export async function extractFromChunk(chunk, { provider, thresholds } = {}) {
  const { parsed, issues, trace } = await runStageLadder({
    chunk,
    stage: 'extract',
    promptVersion: PROMPT_VERSION,
    provider,
    buildMessages: () => buildExtractionMessages(chunk),
    buildRepairMessages: (raw, errors) => buildRepairMessages(chunk, raw, errors),
    validate: validateExtractionResponse,
  });

  const entities = (parsed?.entities ?? []).map((item, i) => ({
    id: `${chunk.id}-e${i + 1}`,
    type: item.type,
    fields: item.fields,
    provenance: {
      sourceId: chunk.sourceId,
      chunkId: chunk.id,
      originalSourceText: chunk.text,
    },
    confidence: item.confidence,
    promptVersion: PROMPT_VERSION,
    status: routeByConfidence(item.confidence, thresholds),
  }));

  return { entities, issues, trace };
}
