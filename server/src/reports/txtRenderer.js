import { httpError } from '../httpError.js';
import { REPORT_LIMITS } from '../../../shared/reportOptions.js';
import { blockWidth, longestWordWidth, padEnd, padStart, textWidth, wrapText } from './textLayout.js';
import { ReportLines } from './reportLines.js';

/*
  The fixed-width plain-text renderer of a report model (see reportModel.js). Every border is ASCII
  (+ - | =), every width is measured in display cells, and every value wraps inside its column or
  after its label instead of being clipped. A table that cannot fit the chosen width even with its
  narrowest columns is refused with the width it needs, never cut. Every line goes through one
  ReportLines, so padding and wrapping stop as soon as the report passes its size limit.
*/

// A column never shrinks below this (or its content, when narrower), nor below its header's longest word up to the cap.
const MIN_COLUMN = 4;
const HEADER_WORD_CAP = 10;
// No column is wider than this; longer values wrap.
const MAX_COLUMN = 60;

// The largest of `values` (0 when empty), without spreading them into Math.max.
const largest = values => values.reduce((max, value) => (value > max ? value : max), 0);

const lineWidth = width => (width === 'auto' ? REPORT_LIMITS.maxAutoWidth : width);

function heading(text, underline, width) {
  const lines = wrapText(text, width);
  return [...lines, underline.repeat(Math.max(largest(lines.map(textWidth)), 1))];
}

// `Label:  value` rows with one value column; a wrapped value continues under its first line.
function labelled(lines, rows, width, indent = '') {
  if (!rows.length) return;
  const labelWidth = Math.min(largest(rows.map(row => textWidth(row.label))), Math.floor((width - indent.length) * 0.4));
  const valueWidth = Math.max(1, width - indent.length - labelWidth - 3);
  for (const row of rows) {
    const labels = wrapText(row.label, labelWidth);
    const values = wrapText(row.value, valueWidth);
    for (let index = 0; index < Math.max(labels.length, values.length); index += 1) {
      const label = padEnd(labels[index] ?? '', labelWidth);
      const separator = index === 0 ? ' : ' : '   ';
      lines.push(`${indent}${label}${separator}${values[index] ?? ''}`.trimEnd());
    }
  }
}

const numberLabel = (number, digits) => `${padStart(String(number), digits)}. `;

function renderList(lines, model, records, width) {
  const digits = String(model.lastNumber).length;
  for (const record of records) {
    const prefix = model.numbering ? numberLabel(record.number, digits) : '- ';
    const others = record.cells
      .filter(cell => !cell.primary && cell.state !== 'na' && !(model.hideEmpty && cell.state === 'missing'))
      .map(cell => `${cell.label}: ${cell.text}`);
    const text = [record.title, ...others].join(' | ');
    const indent = ' '.repeat(prefix.length);
    wrapText(text, Math.max(1, width - prefix.length)).forEach((line, index) => lines.push(`${index ? indent : prefix}${line}`.trimEnd()));
  }
}

function renderRecords(lines, model, records, width) {
  const digits = String(model.lastNumber).length;
  records.forEach((record, position) => {
    if (position) lines.push('');
    const prefix = model.numbering ? numberLabel(record.number, digits) : '';
    const indent = ' '.repeat(Math.max(prefix.length, 2));
    wrapText(record.title, Math.max(1, width - prefix.length))
      .forEach((line, index) => lines.push(`${index ? ' '.repeat(prefix.length) : prefix}${line}`.trimEnd()));
    const rows = record.cells
      .filter(cell => !cell.primary && cell.state !== 'na' && !(model.hideEmpty && cell.state === 'missing'))
      .map(cell => ({ label: cell.label, value: cell.text }));
    labelled(lines, rows, width, indent);
  });
}

/*
  Column widths: each column wants its widest line (capped at MAX_COLUMN) and needs at least its
  minimum. When the wanted widths do not fit, they are cut to one common level, the highest that
  fits: a column that wants less keeps its whole width, a column whose minimum is above the level
  keeps its minimum, and every other column gets the level. Cells left over go one by one to the
  columns at the level, from the left.
*/
function columnWidths(columns, rows, target, auto) {
  const wanted = columns.map((column, index) => Math.min(MAX_COLUMN,
    Math.max(1, textWidth(column.label), largest(rows.map(row => blockWidth(row[index]))))));
  const minimum = columns.map((column, index) => {
    const header = Math.min(HEADER_WORD_CAP, longestWordWidth(column.label));
    const content = largest(rows.map(row => blockWidth(row[index])));
    return Math.min(wanted[index], Math.max(MIN_COLUMN, header, Math.min(2, content)));
  });
  const frame = 1 + columns.length * 3;
  const wantedTotal = frame + wanted.reduce((sum, value) => sum + value, 0);
  const limit = auto ? REPORT_LIMITS.maxAutoWidth : target;
  if (wantedTotal <= limit) return { widths: wanted };
  const required = frame + minimum.reduce((sum, value) => sum + value, 0);
  if (required > limit) throw httpError(400, 'REPORT_LAYOUT_TOO_WIDE', { width: limit, required });
  const available = limit - frame;
  const at = level => wanted.map((value, index) => Math.max(minimum[index], Math.min(value, level)));
  const total = level => at(level).reduce((sum, value) => sum + value, 0);
  let level = 0;
  while (level < MAX_COLUMN && total(level + 1) <= available) level += 1;
  const widths = at(level);
  let spare = available - total(level);
  for (let index = 0; index < widths.length && spare > 0; index += 1) {
    if (widths[index] === level && level < wanted[index]) {
      widths[index] += 1;
      spare -= 1;
    }
  }
  return { widths };
}

function renderTableRows(output, columns, rows, widths, border, separate) {
  const line = cells => `|${cells.map((cell, index) => ` ${columns[index].align === 'right'
    ? padStart(cell, widths[index]) : padEnd(cell, widths[index])} `).join('|')}|`;
  rows.forEach((row, position) => {
    if (separate && position) output.push(border);
    const wrapped = row.map((text, index) => wrapText(text, widths[index]));
    const height = largest(wrapped.map(cell => cell.length));
    for (let index = 0; index < height; index += 1) output.push(line(wrapped.map(cell => cell[index] ?? '')));
  });
}

function tableColumns(model) {
  const columns = model.columns.map(column => ({ label: column.label, align: column.align }));
  return model.numbering ? [{ label: model.numberLabel, align: 'right' }, ...columns] : columns;
}

const tableRow = (model, record) => [
  ...(model.numbering ? [String(record.number)] : []),
  ...record.cells.map(cell => (cell.state === 'na' ? '' : cell.text))
];

// `maxBytes` bounds the rendered size; see ReportLines.
export function renderTxt(model, { maxBytes = Infinity } = {}) {
  const lines = new ReportLines(maxBytes);
  // Headings and notes wrap at the chosen width (Auto: its bound); a table fits its own columns into it.
  const width = lineWidth(model.width);
  let table = null;
  if (model.layout === 'table' && model.columns.length) {
    const columns = tableColumns(model);
    const allRows = model.groups.flatMap(group => group.records.map(record => tableRow(model, record)));
    const { widths } = columnWidths(columns, allRows.length ? allRows : [columns.map(() => '')], model.width, model.width === 'auto');
    table = { columns, widths };
  }

  if (model.header) {
    lines.append(heading(model.title, '=', width));
    lines.push('');
    labelled(lines, model.header, width);
    lines.push('');
  }

  if (!model.recordCount) lines.push(model.emptyText);
  model.groups.forEach((group, position) => {
    if (group.heading) {
      if (position) lines.push('');
      lines.append(heading(group.heading, '-', width));
      lines.push('');
    }
    if (model.layout === 'list') renderList(lines, model, group.records, width);
    else if (model.layout === 'records') renderRecords(lines, model, group.records, width);
    else {
      const border = `+${table.widths.map(value => '-'.repeat(value + 2)).join('+')}+`;
      const rows = group.records.map(record => tableRow(model, record));
      const separate = rows.some(row => row.some((text, index) => wrapText(text, table.widths[index]).length > 1));
      lines.push(border);
      renderTableRows(lines, table.columns, [table.columns.map(column => column.label)], table.widths, border, false);
      lines.push(`+${table.widths.map(value => '='.repeat(value + 2)).join('+')}+`);
      renderTableRows(lines, table.columns, rows, table.widths, border, separate);
      lines.push(border);
    }
  });

  if (model.previewNote) lines.append(['', ...wrapText(model.previewNote, width)]);
  if (model.footer) lines.append(['', ...wrapText(model.footer, width)]);
  return lines.text();
}
