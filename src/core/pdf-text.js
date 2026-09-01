// Deterministic PDF text reassembly: positioned text items -> reading-order
// guide text. Owns line grouping (y tolerance), x-ordering within a line,
// and block breaks on large vertical gaps, so the rest of the pipeline sees
// the same blank-line-separated blocks a pasted guide has. The view adapter
// maps pdf.js text items to plain {str, x, y}; this module never touches
// pdf.js itself.

const LINE_TOLERANCE = 2; // y units treated as the same baseline
const BLOCK_GAP_FACTOR = 1.8; // gap > factor × median line gap = new block

function groupIntoLines(items) {
  const kept = items.filter((item) => item.str.trim().length > 0);
  const sorted = [...kept].sort((a, b) => b.y - a.y || a.x - b.x);

  const lines = [];
  for (const item of sorted) {
    const line = lines.at(-1);
    if (line && Math.abs(line.y - item.y) <= LINE_TOLERANCE) {
      line.items.push(item);
    } else {
      lines.push({ y: item.y, items: [item] });
    }
  }
  return lines.map((line) => ({
    y: line.y,
    text: line.items
      .sort((a, b) => a.x - b.x)
      .map((item) => item.str.trim())
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim(),
  }));
}

function pageToText(items) {
  const lines = groupIntoLines(items);
  if (lines.length === 0) return '';

  const gaps = [];
  for (let i = 1; i < lines.length; i++) {
    gaps.push(lines[i - 1].y - lines[i].y);
  }
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const median = sortedGaps[Math.floor(sortedGaps.length / 2)] ?? 0;

  let text = lines[0].text;
  for (let i = 1; i < lines.length; i++) {
    const gap = lines[i - 1].y - lines[i].y;
    text += median > 0 && gap > median * BLOCK_GAP_FACTOR ? '\n\n' : '\n';
    text += lines[i].text;
  }
  return text;
}

// Each argument is one page's item array; pages join with block breaks.
export function itemsToGuideText(...pages) {
  return pages
    .map(pageToText)
    .filter((text) => text.length > 0)
    .join('\n\n');
}
