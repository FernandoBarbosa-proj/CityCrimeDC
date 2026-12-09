import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareBlocks, suggest, formatStreet } from '../js/suggest.js';

const index = prepareBlocks({
  streets: [
    '10th street nw',          // 0
    '14th street nw',          // 1
    'euclid street nw',        // 2
    'p street nw',             // 3
    'park road nw',            // 4
    'pennsylvania avenue nw',  // 5
    'u street nw',             // 6
    'north capitol street',    // 7
  ],
  ranges: [
    [1, 1900, 1999, 5],
    [3, 1400, 1499, 7], [3, 1500, 1599, 8],
    [4, 1400, 1499, 3],
    [5, 1600, 1699, 9],
  ],
  corners: [[1, 2, 11], [1, 6, 12]],
});
const labels = query => suggest(index, query).map(s => s.label);

test('formatStreet capitalises words and keeps quadrants and ordinals right', () => {
  assert.equal(formatStreet('10th street nw'), '10th Street NW');
  assert.equal(formatStreet('martin luther king jr avenue se'), 'Martin Luther King Jr Avenue SE');
  assert.equal(formatStreet('north capitol street'), 'North Capitol Street');
  assert.equal(formatStreet('1st place ne'), '1st Place NE');
  assert.equal(formatStreet('pennsylvania avenue se eastbound'), 'Pennsylvania Avenue SE Eastbound');
  assert.equal(formatStreet('ne street'), 'Ne Street');
});

test('a house number and a street find the block that contains the number', () => {
  assert.deepEqual(suggest(index, '1420 p st nw'), [
    { kind: 'block', label: '1400–1499 block of P Street NW', hex: 7 },
  ]);
  assert.deepEqual(labels('1650 Pennsylvania Ave.'), ['1600–1699 block of Pennsylvania Avenue NW']);
  // A number no block contains suggests nothing; pressing Go still searches.
  assert.deepEqual(labels('900 p street nw'), []);
});

test('a house number with a partial street lists the exact street first', () => {
  assert.deepEqual(labels('1420 p'), [
    '1400–1499 block of P Street NW',
    '1400–1499 block of Park Road NW',
  ]);
});

test('a partial street name lists streets, exact words first', () => {
  assert.deepEqual(suggest(index, 'p'), [
    { kind: 'street', label: 'P Street NW', text: 'P Street NW ' },
    { kind: 'street', label: 'Park Road NW', text: 'Park Road NW ' },
    { kind: 'street', label: 'Pennsylvania Avenue NW', text: 'Pennsylvania Avenue NW ' },
  ]);
  assert.deepEqual(labels('penn'), ['1600–1699 block of Pennsylvania Avenue NW']);
  // A word from the middle of the name works too.
  assert.deepEqual(labels('capitol'), []);            // the one match has no blocks to offer
  assert.deepEqual(labels('eucl'), ['14th Street NW and Euclid Street NW']);
});

test('a finished word is taken as written, unless no street has it', () => {
  // "p st" is P Street, not Park Road or Pennsylvania Avenue ...
  assert.deepEqual(labels('1420 p st'), ['1400–1499 block of P Street NW']);
  // ... but "penn ave" still finds Pennsylvania Avenue, and "14 st" is 14th Street.
  assert.deepEqual(labels('1650 penn ave'), ['1600–1699 block of Pennsylvania Avenue NW']);
  assert.deepEqual(labels('1950 14 st'), ['1900–1999 block of 14th Street NW']);
});

test('a street that is the only match lists its blocks, then its corners', () => {
  assert.deepEqual(labels('p st'), ['1400–1499 block of P Street NW', '1500–1599 block of P Street NW']);
  assert.deepEqual(labels('P Street NW '), ['1400–1499 block of P Street NW', '1500–1599 block of P Street NW']);
  assert.deepEqual(labels('14'), [
    '1900–1999 block of 14th Street NW',
    '14th Street NW and Euclid Street NW',
    '14th Street NW and U Street NW',
  ]);
  // "14 st nw" is a street, not house number 14 on some street.
  assert.deepEqual(labels('14 st nw')[0], '1900–1999 block of 14th Street NW');
});

test('two streets joined by "and" or "&" find their corner, in either order', () => {
  const corner = [{ kind: 'block', label: '14th Street NW and U Street NW', hex: 12 }];
  assert.deepEqual(suggest(index, '14th and u'), corner);
  assert.deepEqual(suggest(index, 'u st & 14th'), corner);
  assert.deepEqual(labels('14th and'), ['14th Street NW and Euclid Street NW', '14th Street NW and U Street NW']);
  assert.deepEqual(labels('p and u'), []);
});

test('"mlk" is Martin Luther King', () => {
  const mlk = prepareBlocks({ streets: ['martin luther king jr avenue se'], ranges: [[0, 2400, 2499, 4]], corners: [] });
  assert.deepEqual(suggest(mlk, '2450 mlk ave').map(s => s.label), ['2400–2499 block of Martin Luther King Jr Avenue SE']);
});

test('nothing typed, or nothing matching, suggests nothing', () => {
  assert.deepEqual(suggest(index, ''), []);
  assert.deepEqual(suggest(index, '   '), []);
  assert.deepEqual(suggest(index, 'zzz'), []);
  assert.deepEqual(suggest(index, '1420'), []);       // a bare number could be anything
  assert.deepEqual(suggest(prepareBlocks({ streets: [], ranges: [], corners: [] }), 'p st'), []);
});

test('the list is capped', () => {
  const many = prepareBlocks({
    streets: ['q street nw'],
    ranges: Array.from({ length: 40 }, (_, k) => [0, k * 100, k * 100 + 99, k]),
    corners: [],
  });
  assert.equal(suggest(many, 'q street').length, 40);          // one street: all its blocks, to scroll through
  assert.equal(suggest(many, 'q street', { limit: 5 }).length, 5);
  const streets = prepareBlocks({ streets: Array.from({ length: 30 }, (_, k) => `a${k} street nw`), ranges: [], corners: [] });
  assert.equal(suggest(streets, 'a').length, 8);               // several streets: a short list
});
