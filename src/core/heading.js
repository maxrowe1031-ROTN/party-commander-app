// The AI may call a whole block a heading and skip it. A real heading is a
// line or two; a longer block (a run-on paragraph of sessions, say) is
// read anyway, so content is never dropped on the classifier's word alone.
const HEADING_MAX_CHARS = 160;
const HEADING_MAX_LINES = 3;
export function looksLikeHeading(text) {
  const lines = text.split('\n').filter((line) => line.trim());
  return text.length <= HEADING_MAX_CHARS && lines.length <= HEADING_MAX_LINES;
}
