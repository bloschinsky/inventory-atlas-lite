/*
  The GitHub-flavored Markdown renderer of a report model (see reportModel.js). Every piece of user
  text is escaped so it stays literal text: no heading, list, emphasis, code, link, image, table cell
  break, or raw HTML can be injected through a value. A value's line breaks are written as `<br>`,
  the only markup the renderer adds inside text, so multiline values never break a table row or a
  list item and nothing is dropped.
*/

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

function renderList(model, records) {
  return records.map(record => {
    const marker = model.numbering ? `${record.number}.` : '-';
    const others = record.cells
      .filter(cell => !cell.primary && cell.state !== 'na' && !(model.hideEmpty && cell.state === 'missing'))
      .map(cell => `${inline(cell.label)}: ${inline(cell.text)}`);
    return `${marker} **${inline(record.title)}**${others.length ? ` — ${others.join(' · ')}` : ''}`;
  });
}

function renderRecords(model, records) {
  const lines = [];
  for (const record of records) {
    lines.push(`${model.groupedHeadings ? '###' : '##'} ${model.numbering ? `${record.number}\\. ` : ''}${headingText(record.title)}`, '');
    const rows = record.cells.filter(cell => !cell.primary && cell.state !== 'na' && !(model.hideEmpty && cell.state === 'missing'));
    for (const cell of rows) lines.push(`- **${inline(cell.label)}:** ${inline(cell.text)}`);
    if (rows.length) lines.push('');
  }
  return lines;
}

function renderTable(model, records) {
  const header = [...(model.numbering ? [model.numberLabel] : []), ...model.columns.map(column => inline(column.label))];
  const align = [...(model.numbering ? ['right'] : []), ...model.columns.map(column => column.align)];
  const row = cells => `| ${cells.join(' | ')} |`;
  return [
    row(header),
    row(align.map(side => (side === 'right' ? '---:' : '---'))),
    ...records.map(record => row([...(model.numbering ? [String(record.number)] : []), ...record.cells.map(cellText)]))
  ];
}

// Appends `more` without spreading it into one call, which a 10,000-record report would overflow.
const append = (lines, more) => { for (const line of more) lines.push(line); };

export function renderMarkdown(model) {
  const lines = [];
  if (model.header) {
    lines.push(`# ${headingText(model.title)}`, '');
    for (const row of model.header) lines.push(`- **${inline(row.label)}:** ${inline(row.value)}`);
    lines.push('');
  }
  if (!model.recordCount) lines.push(inline(model.emptyText), '');
  for (const group of model.groups) {
    if (group.heading) lines.push(`## ${headingText(group.heading)}`, '');
    if (model.layout === 'list') append(lines, [...renderList(model, group.records), '']);
    else if (model.layout === 'table') append(lines, [...renderTable(model, group.records), '']);
    else append(lines, renderRecords(model, group.records));
  }
  if (model.previewNote) lines.push(`> ${inline(model.previewNote)}`, '');
  if (model.footer) lines.push('---', '', `*${inline(model.footer)}*`, '');
  while (lines.at(-1) === '') lines.pop();
  return `${lines.join('\n')}\n`;
}
