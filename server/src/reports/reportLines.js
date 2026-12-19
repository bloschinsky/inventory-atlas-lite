import { httpError } from '../httpError.js';

export const reportTooLarge = maxBytes => httpError(400, 'REPORT_TOO_LARGE', { max: Math.floor(maxBytes / 1024 / 1024) });

/*
  The lines of a report as a renderer writes them, with a running size. Every UTF-16 code unit takes
  at least one UTF-8 byte, so once the code units and line breaks written pass `maxBytes`, the encoded
  report would too: rendering stops there with REPORT_TOO_LARGE instead of padding and wrapping the
  rest. The exact byte count is still checked on the finished text.
*/
export class ReportLines {
  constructor(maxBytes = Infinity) {
    this.lines = [];
    this.size = 0;
    this.maxBytes = maxBytes;
  }

  push(...lines) {
    for (const line of lines) this.add(line);
  }

  // Appends every line of `more`, without spreading it into one call that a long report would overflow.
  append(more) {
    for (const line of more) this.add(line);
  }

  add(line) {
    this.size += line.length + 1;
    if (this.size > this.maxBytes) throw reportTooLarge(this.maxBytes);
    this.lines.push(line);
  }

  get last() {
    return this.lines.at(-1);
  }

  pop() {
    const line = this.lines.pop();
    this.size -= line.length + 1;
    return line;
  }

  text() {
    return `${this.lines.join('\n')}\n`;
  }
}
