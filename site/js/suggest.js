// Address suggestions from the block addresses in the crime data itself.
// Pure matching logic: no DOM, no network. data/blocks.json holds
//   streets: lower-case names, each stored once
//   ranges:  [street, low, high, hexagon]   "1400 - 1499 block of p street nw"
//   corners: [street, street, hexagon]      "14th street nw and u street nw"
// A block is in the file only if a crime was reported there since 2022.

const QUADRANTS = new Set(['nw', 'ne', 'sw', 'se']);
const SHORT = {
  st: 'street', str: 'street', ave: 'avenue', av: 'avenue', rd: 'road', pl: 'place', dr: 'drive',
  ct: 'court', ter: 'terrace', terr: 'terrace', ln: 'lane', blvd: 'boulevard', pkwy: 'parkway',
  cir: 'circle', sq: 'square', aly: 'alley', hwy: 'highway',
};
const STREET_LIMIT = 8;   // when several streets match
const BLOCK_LIMIT = 60;   // when one street matches and its blocks are listed
const natural = new Intl.Collator('en', { numeric: true });

export function formatStreet(name) {
  return name.split(' ').map((word, i, words) => {
    // The quadrant is the last word, except on ramps ("... avenue se eastbound").
    if (i > 0 && QUADRANTS.has(word)) return word.toUpperCase();
    if (/^\d/.test(word)) return word;
    return word.charAt(0).toUpperCase() + word.slice(1);
  }).join(' ');
}

export function prepareBlocks(raw) {
  const streets = raw.streets.map(name => ({ name, tokens: name.split(' '), label: formatStreet(name), ranges: [], corners: [] }));
  for (const [s, low, high, hex] of raw.ranges) streets[s].ranges.push({ low, high, hex });
  for (const [a, b, hex] of raw.corners) {
    const corner = { a: streets[a], b: streets[b], hex };
    streets[a].corners.push(corner);
    if (b !== a) streets[b].corners.push(corner);
  }
  for (const street of streets) street.ranges.sort((x, y) => x.low - y.low || x.high - y.high);
  return { streets };
}

// Words of a typed street. Abbreviations are spelled out, except in the first
// word, where "st" or "ct" may be the start of a name.
function words(text) {
  return text.split(' ').filter(Boolean)
    .map((word, i) => (i > 0 && SHORT[word]) || word)
    .flatMap(word => (word === 'mlk' ? ['martin', 'luther', 'king'] : [word]));
}

// How well the typed words fit a street: null for no fit, otherwise a rank
// where lower is better. Each typed word must begin a different word of the
// street, in order.
// "14" is the whole of "14th".
const same = (token, word) => token === word || (/^\d+$/.test(word) && /^\d+(st|nd|rd|th)$/.test(token) && parseInt(token, 10) === Number(word));

function fit(street, typed) {
  let at = 0;
  let exact = 0;
  let first = -1;
  let finished = true;   // every word but the last, which may still be being typed, is complete
  typed.forEach((word, i) => {
    while (at < street.tokens.length && !street.tokens[at].startsWith(word)) at++;
    if (at === street.tokens.length) { at = Infinity; return; }
    if (first < 0) first = at;
    if (same(street.tokens[at], word)) exact++;
    else if (i < typed.length - 1) finished = false;
    at++;
  });
  if (at === Infinity) return null;
  const whole = exact === street.tokens.length;
  return { finished, rank: [whole ? 0 : 1, finished ? 0 : 1, first === 0 ? 0 : 1, -exact, street.tokens.length, street.name.length] };
}

function matching(index, typed) {
  const hits = [];
  for (const street of index.streets) {
    const found = fit(street, typed);
    if (found) hits.push({ street, ...found });
  }
  hits.sort((x, y) => {
    for (let i = 0; i < x.rank.length; i++) if (x.rank[i] !== y.rank[i]) return x.rank[i] - y.rank[i];
    return natural.compare(x.street.name, y.street.name);
  });
  // A street typed in full stands alone: "p street nw" is not also "park street nw".
  if (hits.length && hits[0].rank[0] === 0) return hits.filter(hit => hit.rank[0] === 0).map(hit => hit.street);
  // Nor is "k st" Kennedy Street; but "penn ave", which names no street exactly, still finds Pennsylvania.
  if (typed.length > 1 && hits.some(hit => hit.finished)) return hits.filter(hit => hit.finished).map(hit => hit.street);
  return hits.map(hit => hit.street);
}

const blockLabel = (street, range) => `${range.low}–${range.high} block of ${street.label}`;
const cornerLabel = corner => `${corner.a.label} and ${corner.b.label}`;
const asBlock = (label, hex) => ({ kind: 'block', label, hex });

function blocksOf(street) {
  const corners = [...street.corners].sort((x, y) => natural.compare(cornerLabel(x), cornerLabel(y)));
  return [
    ...street.ranges.map(range => asBlock(blockLabel(street, range), range.hex)),
    ...corners.map(corner => asBlock(cornerLabel(corner), corner.hex)),
  ];
}

// Streets as suggestions; a single match lists its blocks and corners instead.
function streetMode(index, typed) {
  const streets = matching(index, typed);
  if (streets.length === 1) return blocksOf(streets[0]).slice(0, BLOCK_LIMIT);
  return streets.slice(0, STREET_LIMIT).map(street => ({ kind: 'street', label: street.label, text: `${street.label} ` }));
}

function cornerMode(index, left, right) {
  const seen = new Set();
  const found = [];
  const pair = (first, second) => {
    const others = second.length ? new Set(matching(index, second)) : null;
    for (const street of matching(index, first)) {
      for (const corner of street.corners) {
        const other = corner.a === street ? corner.b : corner.a;
        if (others && !others.has(other)) continue;
        if (!seen.has(corner)) { seen.add(corner); found.push(corner); }
      }
    }
  };
  if (left.length) pair(left, right);
  if (right.length) pair(right, left);
  return found
    .sort((x, y) => natural.compare(cornerLabel(x), cornerLabel(y)))
    .slice(0, STREET_LIMIT)
    .map(corner => asBlock(cornerLabel(corner), corner.hex));
}

export function suggest(index, query, { limit = Infinity } = {}) {
  const text = query.toLowerCase().replace(/&/g, ' and ').replace(/[.,#]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return [];

  const joined = text.match(/^(.*?)\s+and(?:\s+(.*))?$/);
  if (joined) return cornerMode(index, words(joined[1]), words(joined[2] ?? '')).slice(0, limit);

  const typed = text.split(' ');
  const out = [];
  if (typed.length > 1 && /^\d+$/.test(typed[0])) {
    const number = Number(typed[0]);
    for (const street of matching(index, words(typed.slice(1).join(' ')))) {
      for (const range of street.ranges) {
        if (range.low <= number && number <= range.high) out.push(asBlock(blockLabel(street, range), range.hex));
      }
      if (out.length >= STREET_LIMIT) break;
    }
  }
  // The same words may also name a street outright ("14 st nw").
  if (!out.length) out.push(...streetMode(index, words(text)));
  return out.slice(0, limit);
}
