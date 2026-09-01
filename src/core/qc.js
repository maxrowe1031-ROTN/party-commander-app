// QC stage agent: chunk + its entities in -> per-entity verdicts out.
// QC checks records against explicit rules (grounding, type sanity, no
// invention); the pipeline demotes "suspect" records to review — QC advises,
// routing decides.

import { validateQCResponse } from './schema.js';
import { runStageLadder } from './stage-runner.js';
import { QC_PROMPT_VERSION, buildQCMessages, appendRepair } from './prompts.js';

export async function qcChunk(chunk, entities, { provider } = {}) {
  if (entities.length === 0) {
    return {
      verdicts: [],
      issues: [],
      trace: { stage: 'qc', promptVersion: QC_PROMPT_VERSION, attempts: 0 },
    };
  }

  const allowedIds = entities.map((e) => e.id);
  const base = buildQCMessages(chunk, entities);
  const { parsed, issues, trace } = await runStageLadder({
    chunk,
    stage: 'qc',
    promptVersion: QC_PROMPT_VERSION,
    provider,
    buildMessages: () => base,
    buildRepairMessages: (raw, errors) => appendRepair(base, raw, errors),
    validate: (response) => validateQCResponse(response, { allowedIds }),
  });

  return { verdicts: parsed?.verdicts ?? [], issues, trace };
}
