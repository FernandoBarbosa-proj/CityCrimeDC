import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, defaultState, encodeState, decodeState } from '../js/state.js';

const meta = {
  last_day: 1801,
  offenses: [
    ...Array.from({ length: 4 }, () => ({ group: 'violent' })),
    ...Array.from({ length: 5 }, () => ({ group: 'property' })),
  ],
  bands: [{}, {}, {}, {}],
};
const hexes = [{ id: 'aaa' }, { id: 'bbb' }, { id: 'ccc' }];
const VIOLENT = [true, true, true, true, false, false, false, false, false];

test('default state is violent crime, all bands, last 24 months', () => {
  assert.deepEqual(defaultState(meta), {
    offenses: VIOLENT, bands: [true, true, true, true], preset: '24', dayFrom: 1072, dayTo: 1801, selected: null,
  });
  assert.deepEqual(Object.keys(PRESETS), ['12', '24', 'all']);
});

test('encodeState writes a compact string', () => {
  assert.equal(encodeState(defaultState(meta), hexes), 'o=0123&b=0123&p=24');
  const s = { ...defaultState(meta), preset: 'custom', dayFrom: 100, dayTo: 200, selected: 1 };
  assert.equal(encodeState(s, hexes), 'o=0123&b=0123&p=c100-200&h=bbb');
});

test('decodeState round-trips', () => {
  const s = {
    offenses: [false, false, false, true, true, false, false, false, false],
    bands: [false, true, false, true], preset: 'custom', dayFrom: 365, dayTo: 729, selected: 2,
  };
  assert.deepEqual(decodeState('#' + encodeState(s, hexes), meta, hexes), s);
  const all = { ...defaultState(meta), preset: 'all', dayFrom: 0, dayTo: 1801 };
  assert.deepEqual(decodeState(encodeState(all, hexes), meta, hexes), all);
});

test('decodeState falls back to defaults for anything invalid', () => {
  const d = defaultState(meta);
  assert.deepEqual(decodeState('', meta, hexes), d);
  assert.deepEqual(decodeState('#o=xyz&b=9&p=toString&h=nope', meta, hexes), d);
  assert.deepEqual(decodeState('#p=c500-100', meta, hexes), d);   // from after to
  assert.deepEqual(decodeState('#p=c0-99999', meta, hexes), d);   // beyond the data
  assert.deepEqual(decodeState('#b=', meta, hexes), d);           // no band at all
  assert.deepEqual(decodeState('#b=4', meta, hexes), d);          // no band 4
  assert.deepEqual(decodeState('#b=0124', meta, hexes), d);
});

test('decodeState accepts a custom range ending on the last day, not the day after', () => {
  const ok = decodeState('#p=c1000-1801', meta, hexes);
  assert.equal(ok.preset, 'custom');
  assert.equal(ok.dayFrom, 1000);
  assert.equal(ok.dayTo, 1801);
  assert.deepEqual(decodeState('#p=c1000-1802', meta, hexes), defaultState(meta));
});

test('decodeState accepts an empty offense list', () => {
  assert.deepEqual(decodeState('#o=', meta, hexes).offenses, new Array(9).fill(false));
});
