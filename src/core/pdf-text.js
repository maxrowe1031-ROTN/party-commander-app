// Deterministic PDF text reassembly: positioned text items -> reading-order
// guide text. Owns line grouping (y tolerance), x-ordering within a line,
// and block breaks on large vertical gaps, so the rest of the pipeline sees
// the same blank-line-separated blocks a pasted guide has. The view adapter
// maps pdf.js text items to plain {str, x, y, width}; this module never
// touches pdf.js itself.
//
// Two-column pages: many guides set text in two columns. Read straight
// across, a line from the left column would be glued to an unrelated line
// from the right. When a page has one clear gutter near its middle, and
// each side is a single column of text (not a table), the page is read
// section by section: down the left column, then down the right. A heading
// set across both columns starts a new section. Schedule grids, which have
// several narrow columns, are still read row by row. Items without a width
// are read the old way.

const LINE_TOLERANCE = 2; // y units treated as the same baseline
const BLOCK_GAP_FACTOR = 1.8; // gap > factor × median line gap = new block
const MIN_GUTTER = 8; // narrowest empty strip counted as a column gutter
const MIN_COLUMN_ROWS = 3; // lines each side needs before it is a column
// In a table, nearly every line of the label column (a time, a name), or
// at least the first line of every block, sits on the same baseline as a
// line of the other column. Text columns drift apart as paragraphs of
// different lengths are spaced out: on real pages, 10-60% of their lines
// and at most 75% of their block starts happen to line up.
const TABLE_ROW_MATCH = 0.9;
const HEADING_GAP_FACTOR = 1.3; // space around a lone left line that heads a section
// In columns, one-line paragraphs make the median gap misleading, so the
// line gap is taken from the tightest tenth of gaps, and a smaller step
// counts as a new block.
const COLUMN_BLOCK_GAP_FACTOR = 1.5;

function groupIntoRows(items) {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const item of sorted) {
    const row = rows.at(-1);
    if (row && Math.abs(row.y - item.y) <= LINE_TOLERANCE) {
      row.items.push(item);
    } else {
      rows.push({ y: item.y, items: [item] });
    }
  }
  return rows;
}

function rowText(items) {
  return [...items]
    .sort((a, b) => a.x - b.x)
    .map((item) => item.str.trim())
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function quantile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length * q)] ?? 0;
}
const median = (values) => quantile(values, 0.5);

function gapsOf(lines) {
  const gaps = [];
  for (let i = 1; i < lines.length; i++) gaps.push(lines[i - 1].y - lines[i].y);
  return gaps;
}

// Lines of one column, top to bottom, with a blank line at each large gap.
function linesToText(lines, lineGap, factor = BLOCK_GAP_FACTOR) {
  let text = lines[0].text;
  for (let i = 1; i < lines.length; i++) {
    const gap = lines[i - 1].y - lines[i].y;
    text += lineGap > 0 && gap > lineGap * factor ? '\n\n' : '\n';
    text += lines[i].text;
  }
  return text;
}

const right = (item) => item.x + item.width;

// The widest strip within x ranges [from, to] that `items` leave empty.
function emptyStrips(items, from, to) {
  const strips = [];
  let start = null;
  for (let x = Math.ceil(from); x <= to; x++) {
    const covered = items.some((item) => item.x < x && x < right(item));
    if (!covered && start === null) start = x;
    if (covered && start !== null) {
      strips.push({ from: start, to: x - 1 });
      start = null;
    }
  }
  if (start !== null) strips.push({ from: start, to: Math.floor(to) });
  return strips;
}

// A side is one column of text if no empty strip splits it inside: in a
// table, cells leave a strip between them; in running text, long lines
// cover the whole column width.
function isSingleColumn(items) {
  const from = Math.min(...items.map((item) => item.x));
  const to = Math.max(...items.map(right));
  return !emptyStrips(items, from, to).some(
    (strip) => strip.to - strip.from >= MIN_GUTTER && strip.from > from && strip.to < to,
  );
}

// The x that divides a two-column page, or null when the page is not one.
function findGutter(items, rows) {
  if (items.some((item) => typeof item.width !== 'number')) return null;
  const minX = Math.min(...items.map((item) => item.x));
  const maxX = Math.max(...items.map(right));
  const span = maxX - minX;
  if (span <= 0) return null;

  // A few lines (a title, a centered heading) may cross the gutter.
  const allowedCrossers = Math.max(1, Math.floor(rows.length * 0.05));
  const from = minX + span * 0.3;
  const to = minX + span * 0.7;
  let best = null;
  let start = null;
  for (let x = Math.ceil(from); x <= to + 1; x++) {
    const crossers = x > to ? Infinity : items.filter((item) => item.x < x && x < right(item)).length;
    if (crossers <= allowedCrossers && start === null) start = x;
    if (crossers > allowedCrossers && start !== null) {
      if (!best || x - start > best.width) best = { width: x - start, mid: (start + x - 1) / 2 };
      start = null;
    }
  }
  if (!best || best.width < MIN_GUTTER) return null;

  const left = items.filter((item) => right(item) <= best.mid);
  const rightSide = items.filter((item) => item.x >= best.mid);
  const rowsOf = (side) => new Set(side.map((item) => rows.findIndex((row) => row.items.includes(item))));
  const leftRows = rowsOf(left);
  const rightRows = rowsOf(rightSide);
  if (leftRows.size < MIN_COLUMN_ROWS || rightRows.size < MIN_COLUMN_ROWS) return null;
  if (!isSingleColumn(left) || !isSingleColumn(rightSide)) return null;
  const shared = [...leftRows].filter((row) => rightRows.has(row)).length;
  if (shared / leftRows.size >= TABLE_ROW_MATCH || shared / rightRows.size >= TABLE_ROW_MATCH) return null;

  // A table whose cells run to different numbers of lines (a time and room
  // beside a title and description) still starts each block level.
  const ysOf = (rowSet) => [...rowSet].map((i) => rows[i].y).sort((a, b) => b - a);
  const leftYs = ysOf(leftRows);
  const rightYs = ysOf(rightRows);
  const asLines = (ys) => ys.map((y) => ({ y }));
  const lineGap = quantile([...gapsOf(asLines(leftYs)), ...gapsOf(asLines(rightYs))], 0.1);
  const blockStarts = (ys) => ys.filter((y, i) => i === 0 || ys[i - 1] - y > lineGap * COLUMN_BLOCK_GAP_FACTOR);
  const linedUp = (ys, other) => ys.filter((y) => other.some((o) => Math.abs(o - y) <= LINE_TOLERANCE)).length / ys.length;
  for (const [mine, other] of [[blockStarts(leftYs), rightYs], [blockStarts(rightYs), leftYs]]) {
    if (mine.length >= MIN_COLUMN_ROWS && linedUp(mine, other) >= TABLE_ROW_MATCH) return null;
  }
  return best.mid;
}

function columnsToText(rows, mid) {
  // Where the right column's text begins.
  const rightStart = Math.min(...rows.flatMap((row) => row.items.filter((item) => item.x >= mid).map((item) => item.x)));
  const sides = rows.map((row) => {
    const left = row.items.filter((item) => right(item) <= mid);
    const rightItems = row.items.filter((item) => item.x >= mid);
    const spanning = row.items.filter((item) => right(item) > mid && item.x < mid);
    // A line that runs into the gutter, but stops short of the right
    // column, beside right-column text, is a long left-column line. (A
    // full-width line that pdf.js split in two runs past that point.)
    if (spanning.length && rightItems.length && spanning.every((item) => right(item) <= rightStart)) return { y: row.y, items: row.items, left: [...left, ...spanning], right: rightItems, spanning: [] };
    return { y: row.y, items: row.items, left, right: rightItems, spanning };
  });

  const leftLines = sides.filter((s) => s.left.length).map((s) => ({ y: s.y }));
  const rightLines = sides.filter((s) => s.right.length).map((s) => ({ y: s.y }));
  const lineGap = quantile([...gapsOf(leftLines), ...gapsOf(rightLines)], 0.1);

  // A lone left line heads a section when: there is room above and below
  // it; the right column is empty from just above it down to where the
  // left column picks up again; and there both columns start together (or
  // the right column has nothing more on this page). A short block at the
  // foot of the left column fails the last test, so it stays in its column.
  function headsSection(i) {
    const row = sides[i];
    if (row.right.length || row.spanning.length) return false;
    const above = sides[i - 1];
    const below = sides[i + 1];
    const roomy = (gap) => gap > lineGap * HEADING_GAP_FACTOR;
    if (above && !roomy(above.y - row.y)) return false;
    if (!below || !roomy(row.y - below.y)) return false;
    const later = sides.slice(i + 1);
    const nextLeft = later.find((s) => s.left.length && !s.spanning.length);
    const nextRight = later.find((s) => s.right.length);
    if (!nextRight) return true;
    if (!nextLeft || Math.abs(nextLeft.y - nextRight.y) > LINE_TOLERANCE) return false;
    const top = row.y + lineGap * HEADING_GAP_FACTOR;
    return !sides.some((s) => s.right.length && s.y < top && s.y > nextLeft.y + LINE_TOLERANCE);
  }

  const segments = [];
  let band = null;
  sides.forEach((row, i) => {
    const full = row.spanning.length > 0 || headsSection(i);
    if (full) {
      band = null;
      const last = segments.at(-1);
      const line = { y: row.y, text: rowText(row.items) };
      if (last?.full) last.lines.push(line);
      else segments.push({ full: true, lines: [line] });
      return;
    }
    if (!band) {
      band = { full: false, left: [], right: [] };
      segments.push(band);
    }
    if (row.left.length) band.left.push({ y: row.y, text: rowText(row.left) });
    if (row.right.length) band.right.push({ y: row.y, text: rowText(row.right) });
  });

  return segments
    .map((segment) => {
      if (segment.full) return linesToText(segment.lines, lineGap, COLUMN_BLOCK_GAP_FACTOR);
      // A column break is not a block break: a block that starts at the
      // foot of the left column may go on at the top of the right one.
      return [segment.left, segment.right]
        .filter((lines) => lines.length)
        .map((lines) => linesToText(lines, lineGap, COLUMN_BLOCK_GAP_FACTOR))
        .join('\n');
    })
    .join('\n\n');
}

function pageToText(items) {
  const kept = items.filter((item) => item.str.trim().length > 0);
  const rows = groupIntoRows(kept);
  if (rows.length === 0) return '';

  const mid = findGutter(kept, rows);
  if (mid !== null) return columnsToText(rows, mid);

  const lines = rows.map((row) => ({ y: row.y, text: rowText(row.items) }));
  return linesToText(lines, median(gapsOf(lines)));
}

// Each argument is one page's item array; pages join with block breaks.
export function itemsToGuideText(...pages) {
  return pages
    .map(pageToText)
    .filter((text) => text.length > 0)
    .join('\n\n');
}
