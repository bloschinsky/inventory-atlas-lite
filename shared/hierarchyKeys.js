/*
  The node keys and ordering rules of the shared inventory browsing API (`/api/items/hierarchy/*`),
  used by the server, which owns the projections, and by the Hierarchy page, which caches and expands
  what it was sent.

  A key is a path of `type:value` segments joined by `/`, so a virtual group nested in another one is
  addressed by its whole path and two groups can never collide:

    inventory                        the virtual root of every projection
    location:<normalized>            a Location group; `location:` alone is No location
    location:<normalized>/uncontained  that Location's Uncontained items group
    category:<id>                    a Category group, by id, never by name
    location:<normalized>/category:<id>  a Category group inside a Location (Location → Category)
    category:<id>/location:<normalized>  a Location group inside a Category (Category → Location)
    item:<id>                        a real item; it appears once per projection, so it needs no path

  The value of a segment escapes `%` and `/`, so any location text is one segment. Keys are never
  stored: they exist only in responses, requests, and the page's expansion state.

  Length is limited per segment, never per key, so a location that can be opened in one grouping can
  be opened in every grouping, alone or nested: its normalized text may be MAX_LOCATION_LENGTH
  characters long however it is escaped, and an id has at most 16 digits.
*/
export const ROOT = 'inventory';
// The groupings, in the order the Hierarchy page offers them; the first is the default.
export const GROUPINGS = ['location', 'category', 'location-category', 'category-location'];
export const UNCONTAINED = 'uncontained';
// The longest normalized location a key addresses, in UTF-16 code units.
export const MAX_LOCATION_LENGTH = 1000;
// Two segments of the longest kind, fully escaped (`%` and `/` take three characters each).
const MAX_KEY_LENGTH = 2 * ('location:'.length + 3 * MAX_LOCATION_LENGTH) + 1;

// Surrounding spaces and letter case never split one location; an empty result means no location.
export const normalizeLocation = value => (value ?? '').trim().toLowerCase();

const escapeSegment = value => String(value).replace(/%/g, '%25').replace(/\//g, '%2F');
const unescapeSegment = value => value.replace(/%2F/gi, '/').replace(/%25/g, '%');

export const locationKey = normalized => `location:${escapeSegment(normalized)}`;
export const uncontainedKey = normalized => `${locationKey(normalized)}/${UNCONTAINED}`;
export const categoryKey = id => `category:${id}`;
export const itemKey = id => `item:${id}`;
// The key of the (location, category) group of a two-level grouping, nested in the order of `group`.
export const pairKey = (group, normalized, id) => (group === 'location-category'
  ? `${locationKey(normalized)}/${categoryKey(id)}` : `${categoryKey(id)}/${locationKey(normalized)}`);

const POSITIVE_ID = /^[1-9]\d{0,15}$/;

// One `type:value` segment: `{ type, location }` for a normalized location, `{ type, id }` otherwise.
function parseSegment(segment) {
  const colon = segment.indexOf(':');
  if (colon < 0) return null;
  const type = segment.slice(0, colon);
  const value = segment.slice(colon + 1);
  if (type === 'location') {
    const location = unescapeSegment(value);
    return location.length <= MAX_LOCATION_LENGTH && normalizeLocation(location) === location && escapeSegment(location) === value
      ? { type, location } : null;
  }
  return (type === 'category' || type === 'item') && POSITIVE_ID.test(value) ? { type, id: Number(value) } : null;
}

/*
  The parsed key: `{ type: 'root' }`, `{ type: 'location', location }`, `{ type: 'uncontained', location }`,
  `{ type: 'category', id }`, `{ type: 'item', id }`, or `{ type: 'pair', group, location, id }` for the
  nested group of the two-level grouping `group`; null for anything else. A location value must
  already be normalized, so one group has exactly one key.
*/
export function parseNodeKey(key) {
  if (typeof key !== 'string' || key.length > MAX_KEY_LENGTH) return null;
  if (key === ROOT) return { type: 'root' };
  const segments = key.split('/');
  if (segments.length > 2) return null;
  const head = parseSegment(segments[0]);
  if (!head) return null;
  if (segments.length === 1) return head;
  if (head.type === 'location' && segments[1] === UNCONTAINED) return { type: 'uncontained', location: head.location };
  const tail = parseSegment(segments[1]);
  if (head.type === 'location' && tail?.type === 'category') return { type: 'pair', group: 'location-category', location: head.location, id: tail.id };
  if (head.type === 'category' && tail?.type === 'location') return { type: 'pair', group: 'category-location', location: tail.location, id: head.id };
  return null;
}

// The most used spelling names a location; equally used ones fall back to code-point order.
export function locationDisplayName(spellings) {
  let best = null;
  for (const [name, count] of spellings) {
    const bestCount = best === null ? 0 : spellings.get(best);
    if (count > bestCount || (count === bestCount && name < best)) best = name;
  }
  return best;
}

/*
  SQLite's NOCASE order, which orders the siblings of every branch: ASCII letters are folded, then
  code points are compared (the byte order of UTF-8). The item id breaks ties, so the order is total.
*/
const foldAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());
export function compareNocase(a, b) {
  const left = [...foldAscii(a)];
  const right = [...foldAscii(b)];
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const difference = left[index].codePointAt(0) - right[index].codePointAt(0);
    if (difference) return difference;
  }
  return left.length - right.length;
}
export const compareItems = (a, b) => compareNocase(a.name, b.name) || a.id - b.id;

// Case folding of the hierarchy search; locale-independent, so the server and the demo agree.
export const foldSearch = text => text.toLowerCase();
