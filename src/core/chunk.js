// Deterministic chunk stage: source record -> ordered chunks.
// Paragraph blocks (split on blank lines); a block too large for one focused
// LLM call is split at line boundaries — real PDFs produce page-sized blocks
// (a whole schedule table) that would otherwise blow the response budget.
// Chunk ids derive from sourceId + position, so replays produce identical ids.

const MAX_CHUNK_CHARS = 1200;

function splitOversized(block) {
  if (block.length <= MAX_CHUNK_CHARS) return [block];
  const pieces = [];
  let current = '';
  for (const line of block.split('\n')) {
    if (current && current.length + line.length + 1 > MAX_CHUNK_CHARS) {
      pieces.push(current);
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

export function chunkSource(source) {
  return source.text
    .split(/\n\s*\n+/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0)
    .flatMap(splitOversized)
    .map((text, i) => ({
      id: `${source.sourceId}-c${i + 1}`,
      sourceId: source.sourceId,
      text,
      classification: null,
      stageTrace: [],
    }));
}
