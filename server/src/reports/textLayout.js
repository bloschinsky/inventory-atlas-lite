/*
  Plain-text measurement and wrapping for the report renderers. A width here is the number of
  terminal cells a text occupies, not its JavaScript length: a grapheme cluster (a letter with its
  combining marks, a flag, an emoji sequence) is measured as one unit, East Asian wide and fullwidth
  characters and emoji take two cells, and zero-width characters take none.
*/

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

// ANSI/VT escape sequences: CSI (ESC [ … final), OSC (ESC ] … BEL or ST), and any other ESC pair.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const ESCAPES = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-_]?/g;
// C0 and C1 controls except the line feed, DEL, and the bidirectional overrides and isolates, which
// could reorder what a reader sees. A tab becomes a single space; carriage returns end lines.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/*
  A stored value as safe plain text: escape sequences and controls removed, every line ending a
  line feed, tabs a space, and trailing spaces of each line dropped. Printable text, including
  meaningful line breaks, is otherwise kept exactly.
*/
export function normalizeText(value) {
  if (value === null || value === undefined) return '';
  return String(value).normalize()
    .replace(/\r\n?/g, '\n')
    .replace(ESCAPES, '')
    .replace(/\t/g, ' ')
    .replace(CONTROLS, '')
    .split('\n').map(line => line.trimEnd()).join('\n');
}

// One line of a single-line text (a title, a label): line breaks become spaces.
export const singleLine = value => normalizeText(value).replace(/\n+/g, ' ').trim();

// The Unicode East Asian Wide (W) and Fullwidth (F) ranges, plus the emoji blocks drawn two cells wide.
const WIDE = [
  [0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3],
  [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1],
  [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea],
  [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b],
  [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
  [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x2e80, 0x303e],
  [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3],
  [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x16fe0, 0x16fe4],
  [0x17000, 0x18cff], [0x1b000, 0x1b2ff], [0x1f004, 0x1f004], [0x1f0cf, 0x1f0cf], [0x1f18e, 0x1f18e],
  [0x1f191, 0x1f19a], [0x1f1e6, 0x1f1ff], [0x1f200, 0x1f2ff], [0x1f300, 0x1f64f], [0x1f680, 0x1f6ff],
  [0x1f7e0, 0x1f7eb], [0x1f900, 0x1f9ff], [0x1fa70, 0x1faff], [0x20000, 0x3fffd]
];
const isWide = code => {
  let low = 0;
  let high = WIDE.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (code < WIDE[middle][0]) high = middle - 1;
    else if (code > WIDE[middle][1]) low = middle + 1;
    else return true;
  }
  return false;
};
const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}\u200b\u2060\ufeff]+$/u;

// The cells of one grapheme cluster: 0, 1, or 2. An emoji presentation selector makes it two.
export function graphemeWidth(grapheme) {
  if (ZERO_WIDTH.test(grapheme)) return 0;
  if (grapheme.includes('\ufe0f') || /\p{Emoji_Presentation}/u.test(grapheme)) return 2;
  return isWide(grapheme.codePointAt(0)) ? 2 : 1;
}

// Printable ASCII is one cell per character, so the common case skips segmentation.
const ASCII = /^[\x20-\x7e]*$/;

export const graphemes = text => (ASCII.test(text) ? text.split('') : Array.from(segmenter.segment(text), part => part.segment));

// The cells of a single line of text.
export function textWidth(text) {
  if (ASCII.test(text)) return text.length;
  let width = 0;
  for (const { segment } of segmenter.segment(text)) width += graphemeWidth(segment);
  return width;
}

// The widest line of a possibly multiline text.
export const blockWidth = text => text.split('\n').reduce((max, line) => Math.max(max, textWidth(line)), 0);

// The widest word: the narrowest a column can be before a word must be split.
export const longestWordWidth = text => text.split(/[\n ]+/).reduce((max, word) => Math.max(max, textWidth(word)), 0);

export const padEnd = (text, width) => text + ' '.repeat(Math.max(0, width - textWidth(text)));
export const padStart = (text, width) => ' '.repeat(Math.max(0, width - textWidth(text))) + text;

// A word wider than `width` cut into pieces at grapheme boundaries; no grapheme is ever split or lost.
function splitWord(word, width) {
  const pieces = [];
  let piece = '';
  let used = 0;
  for (const grapheme of graphemes(word)) {
    const cells = graphemeWidth(grapheme);
    if (used + cells > width && piece) {
      pieces.push(piece);
      piece = '';
      used = 0;
    }
    piece += grapheme;
    used += cells;
  }
  if (piece) pieces.push(piece);
  return pieces;
}

/*
  The lines of `text` no wider than `width` cells. Existing line breaks are kept, words wrap at
  spaces, and a word that is wider than a whole line is broken across lines without losing a single
  character. Runs of spaces inside a line are kept; a space where a line wraps is the only character
  that ends up nowhere, exactly as in any word-wrapped text. An empty text is one empty line.
*/
export function wrapText(text, width) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    if (textWidth(paragraph) <= width) {
      lines.push(paragraph);
      continue;
    }
    let line = '';
    let used = 0;
    // Words keep the spaces before them, so a run of spaces inside a line survives.
    for (const token of paragraph.match(/ *[^ ]+| +$/g) ?? []) {
      const word = token.trimStart();
      const gap = token.length - word.length;
      const cells = textWidth(word);
      if (line && used + gap + cells <= width) {
        line += token;
        used += gap + cells;
        continue;
      }
      if (line) lines.push(line);
      const leading = line ? '' : ' '.repeat(Math.min(gap, Math.max(0, width - cells)));
      if (textWidth(leading) + cells <= width) {
        line = leading + word;
        used = textWidth(line);
        continue;
      }
      const pieces = splitWord(word, width);
      for (const piece of pieces.slice(0, -1)) lines.push(piece);
      line = pieces.at(-1) ?? '';
      used = textWidth(line);
    }
    lines.push(line);
  }
  return lines;
}
