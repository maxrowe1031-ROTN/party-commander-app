// Deterministic parse stage: raw pasted text -> source record.
// No LLM involvement; the same text always yields the same sourceId so
// stored runs and fixtures replay identically.

// FNV-1a 32-bit — tiny, deterministic, dependency-free content hash.
function hashText(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function parseGuide(rawText) {
  if (typeof rawText !== 'string') {
    throw new TypeError('parseGuide expects a string');
  }
  const text = rawText.replace(/\r\n?/g, '\n').trim();
  if (text.length === 0) {
    throw new Error('parseGuide: guide text is empty');
  }
  return {
    sourceId: `src-${hashText(text)}`,
    text,
  };
}
