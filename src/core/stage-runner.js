// The one repair-then-issue ladder every LLM stage shares (locked decision):
// call → parse JSON → validate → on failure one repair call → then an issue,
// never a crash. Stages differ only in prompts, validation, and what they do
// with the parsed result.

function stripCodeFence(text) {
  const match = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return match ? match[1] : text.trim();
}

function tryParse(raw) {
  try {
    return { parsed: JSON.parse(stripCodeFence(raw)), errors: [] };
  } catch (err) {
    return {
      parsed: null,
      errors: [{ path: '', message: `response is not parseable JSON (${err.message})` }],
    };
  }
}

export function makeIssue(chunk, stage, reason, raw = null) {
  return { chunkId: chunk.id, sourceId: chunk.sourceId, stage, reason, raw };
}

// Runs the ladder. Returns {parsed, issues, trace} — parsed is null when both
// attempts failed (and issues then holds exactly one issue).
export async function runStageLadder({
  chunk,
  stage,
  promptVersion,
  provider,
  buildMessages,
  buildRepairMessages,
  validate,
}) {
  const trace = { stage, promptVersion, attempts: 0 };
  let messages = buildMessages();
  let lastErrors = [];
  let raw = null;

  for (let attempt = 1; attempt <= 2; attempt++) {
    trace.attempts = attempt;
    try {
      raw = await provider.chat(messages);
      trace.raw = raw;
    } catch (err) {
      return {
        parsed: null,
        issues: [makeIssue(chunk, stage, `provider call failed: ${err.message}`)],
        trace,
      };
    }

    const { parsed, errors: parseErrors } = tryParse(raw);
    if (parsed) {
      const result = validate(parsed);
      if (result.ok) {
        return { parsed, issues: [], trace };
      }
      lastErrors = result.errors;
    } else {
      lastErrors = parseErrors;
    }

    messages = buildRepairMessages(raw, lastErrors);
  }

  const reason = `response failed validation after repair attempt: ${lastErrors
    .map((e) => (e.path ? `${e.path}: ${e.message}` : e.message))
    .join('; ')}`;
  return { parsed: null, issues: [makeIssue(chunk, stage, reason, raw)], trace };
}
