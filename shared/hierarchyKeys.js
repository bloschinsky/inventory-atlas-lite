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
    item:<id>                        a real item; it appears once per projection, so it needs no path

  The value of a segment escapes `%` and `/`, so any location text is one segment. Keys are never
  stored: they exist only in responses, requests, and the page's expansion state.
*/
export const ROOT = 'inventory';
export const GROUPINGS = ['location', 'category'];
export const UNCONTAINED = 'uncontained';

// Surrounding spaces and letter case never split one location; an empty result means no location.
export const normalizeLocation = value => (value ?? '').trim().toLowerCase();

const escapeSegment = value => String(value).replace(/%/g, '%25').replace(/\//g, '%2F');
const unescapeSegment = value => value.replace(/%2F/gi, '/').replace(/%25/g, '%');

export const locationKey = normalized => `location:${escapeSegment(normalized)}`;
export const uncontainedKey = normalized => `${locationKey(normalized)}/${UNCONTAINED}`;
export const categoryKey = id => `category:${id}`;
export const itemKey = id => `item:${id}`;

const POSITIVE_ID = /^[1-9]\d{0,15}$/;

/*
  The parsed key: `{ type: 'root' }`, `{ type: 'location', location }`, `{ type: 'uncontained', location }`,
  `{ type: 'category', id }`, or `{ type: 'item', id }`; null for anything else. A location value must
  already be normalized, so one group has exactly one key.
*/
export function parseNodeKey(key) {
  if (typeof key !== 'string' || key.length > 1000) return null;
  if (key === ROOT) return { type: 'root' };
  const [head, ...rest] = key.split('/');
  const colon = head.indexOf(':');
  if (colon < 0) return null;
  const type = head.slice(0, colon);
  const value = head.slice(colon + 1);
  if (type === 'location') {
    const location = unescapeSegment(value);
    if (normalizeLocation(location) !== location || escapeSegment(location) !== value) return null;
    if (!rest.length) return { type: 'location', location };
    return rest.length === 1 && rest[0] === UNCONTAINED ? { type: 'uncontained', location } : null;
  }
  if (rest.length || !POSITIVE_ID.test(value)) return null;
  if (type === 'category' || type === 'item') return { type, id: Number(value) };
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
