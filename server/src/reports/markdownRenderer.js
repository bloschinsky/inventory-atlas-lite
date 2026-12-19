/*
  The GitHub-flavored Markdown renderer of a report model (see reportModel.js). Every piece of user
  text is escaped so it stays literal text: no heading, list, emphasis, code, link, image, table cell
  break, or raw HTML can be injected through a value. A value's line breaks are written as `<br>`,
  the only markup the renderer adds inside text, so multiline values never break a table row or a
  list item and nothing is dropped. Every line goes through one ReportLines, so rendering stops as
  soon as the report passes its size limit.
*/

import { ReportLines } from './reportLines.js';

/*
  The inline characters that can open Markdown syntax inside a line: emphasis, code, links and
  images, raw HTML and entities, table cell breaks, strikethrough, math, and the backslash itself.
  A value never starts a line (it always follows a marker, a label, or <br>), so block syntax such
  as # headings, list markers, or > quotes cannot begin there and needs no escape.
*/
const SPECIAL = /[\\`*_[\]<>|~&$]/g;

export const escapeMarkdown = text => text.replace(SPECIAL, '\\$&');

// One value as inline Markdown: escaped, its lines joined by <br>. Spaces runs would collapse, so they are kept as &nbsp;.
const inline = text => text.split('\n')
  .map(line => escapeMarkdown(line).replace(/ {2,}/g, run => ` ${'&nbsp;'.repeat(run.length - 1)}`))
  .join('<br>');

// Heading text also escapes #, which would otherwise close an ATX heading when it ends one.
const headingText = text => inline(text).replace(/#/g, '\\#');

const cellText = cell => (cell.state === 'na' ? '' : inline(cell.text));

function renderList(lines, model, records) {
  for (const record of records) {
    const marker = model.numbering ? `${record.number}.` : '-';
    const others = record.cells
      .filter(cell => !cell.primary && cell.state !== 'na' && !(model.hideEmpty && cell.state === 'missing'))
      .map(cell => `${inline(cell.label)}: ${inline(cell.text)}`);
    lines.push(`${marker} **${inline(record.title)}**${others.length ? ` — ${others.join(' · ')}` : ''}`);
  }
}

function renderRecords(lines, model, records) {
  for (const record of records) {
    lines.push(`${model.groupedHeadings ? '###' : '##'} ${model.numbering ? `${record.number}\\. ` : ''}${headingText(record.title)}`, '');
    const rows = record.cells.filter(cell => !cell.primary && cell.state !== 'na' && !(model.hideEmpty && cell.state === 'missing'));
    for (const cell of rows) lines.push(`- **${inline(cell.label)}:** ${inline(cell.text)}`);
    if (rows.length) lines.push('');
  }
}

function renderTable(lines, model, records) {
  const header = [...(model.numbering ? [model.numberLabel] : []), ...model.columns.map(column => inline(column.label))];
  const align = [...(model.numbering ? ['right'] : []), ...model.columns.map(column => column.align)];
  const row = cells => `| ${cells.join(' | ')} |`;
  lines.push(row(header), row(align.map(side => (side === 'right' ? '---:' : '---'))));
  for (const record of records) lines.push(row([...(model.numbering ? [String(record.number)] : []), ...record.cells.map(cellText)]));
}

// `maxBytes` bounds the rendered size; see ReportLines.
export function renderMarkdown(model, { maxBytes = Infinity } = {}) {
  const lines = new ReportLines(maxBytes);
  if (model.header) {
    lines.push(`# ${headingText(model.title)}`, '');
    for (const row of model.header) lines.push(`- **${inline(row.label)}:** ${inline(row.value)}`);
    lines.push('');
  }
  if (!model.recordCount) lines.push(inline(model.emptyText), '');
  for (const group of model.groups) {
    if (group.heading) lines.push(`## ${headingText(group.heading)}`, '');
    if (model.layout === 'list') renderList(lines, model, group.records);
    else if (model.layout === 'table') renderTable(lines, model, group.records);
    else renderRecords(lines, model, group.records);
    if (model.layout !== 'records') lines.push('');
  }
  if (model.previewNote) lines.push(`> ${inline(model.previewNote)}`, '');
  if (model.footer) lines.push('---', '', `*${inline(model.footer)}*`, '');
  while (lines.last === '') lines.pop();
  return lines.text();
}
