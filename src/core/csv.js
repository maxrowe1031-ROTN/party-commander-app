// Deterministic CSV input: hand-rolled RFC-4180-style parser (quoted cells,
// escaped quotes, CRLF) plus a converter that renders tabular rows as
// labeled text blocks, so tabular input flows through the same parse →
// chunk → stages path as pasted text. XLSX input shares rowsToGuideText —
// SheetJS only turns the workbook into rows.

export function parseCSVRows(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell.trim() === '') {
      // a quote opens a quoted cell only at the start of the cell (spaces
      // before it are dropped); inside an unquoted cell (6" riser) it is
      // just a character
      cell = '';
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

// First row is the header; each following row becomes one blank-line-
// separated block of "Header: value" lines. Empty cells and blank rows are
// skipped.
export function rowsToGuideText(rows) {
  const [header, ...dataRows] = rows;
  const blocks = [];

  for (const row of dataRows) {
    const lines = [];
    row.forEach((cell, i) => {
      const value = String(cell ?? '').trim();
      if (value.length === 0) return;
      const label = String(header?.[i] ?? `Column ${i + 1}`).trim();
      lines.push(`${label}: ${value}`);
    });
    if (lines.length > 0) blocks.push(lines.join('\n'));
  }

  return blocks.join('\n\n');
}
