// Classify stage agent: chunk in -> classification label + confidence out.
// A failed classification is an issue, and the pipeline falls back to
// treating the chunk as extractable — classification narrows work, it never
// silently discards content.

import { validateClassifyResponse } from './schema.js';
import { runStageLadder } from './stage-runner.js';
import {
  CLASSIFY_PROMPT_VERSION,
  buildClassifyMessages,
  appendRepair,
} from './prompts.js';

export async function classifyChunk(chunk, { provider } = {}) {
  const base = buildClassifyMessages(chunk);
  const { parsed, issues, trace } = await runStageLadder({
    chunk,
    stage: 'classify',
    promptVersion: CLASSIFY_PROMPT_VERSION,
    provider,
    buildMessages: () => base,
    buildRepairMessages: (raw, errors) => appendRepair(base, raw, errors),
    validate: validateClassifyResponse,
  });

  return {
    classification: parsed
      ? { label: parsed.classification, confidence: parsed.confidence }
      : null,
    issues,
    trace,
  };
}
