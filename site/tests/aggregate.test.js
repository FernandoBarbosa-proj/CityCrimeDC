import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NEIGHBOR_WEIGHT, ownCounts, areaCounts, weightedScores,
  CLASS_PERCENTILES, classBreaks, classOf, percentileOf, canRank, summarize, nearestHex,
} from '../js/aggregate.js';

// Three hexagons in a row: 0 - 1 - 2.
const hexes = [
  { n: [1], c: [38.90, -77.03] },
  { n: [0, 2], c: [38.91, -77.03] },
  { n: [1], c: [38.92, -77.03] },
];
const inc = {
  hex:     [0, 0, 1, 2, 2, 2],
  offense: [3, 5, 3, 3, 0, 3],
  band:    [0, 0, 1, 2, 3, 0],
  day:     [10, 10, 400, 800, 800, 900],
};
const violent = [true, true, true, true, false, false, false, false, false];
const all = { offenses: violent, bands: [true, true, true, true], dayFrom: 0, dayTo: 1000 };
const starts = [{ year: 2022, startDay: 0 }, { year: 2023, startDay: 365 }, { year: 2024, startDay: 730 }];

test('ownCounts applies offense, band and period filters', () => {
  assert.deepEqual([...ownCounts(inc, 3, all)], [1, 1, 3]);
  assert.deepEqual([...ownCounts(inc, 3, { ...all, bands: [true, false, false, false] })], [1, 0, 1]);
  assert.deepEqual([...ownCounts(inc, 3, { ...all, dayTo: 500 })], [1, 1, 0]);
  assert.deepEqual([...ownCounts(inc, 3, { ...all, dayFrom: 10, dayTo: 10 })], [1, 0, 0]);
});

test('ownCounts can ignore the band filter', () => {
  const f = { ...all, bands: [true, false, false, false] };
  assert.deepEqual([...ownCounts(inc, 3, f, { allBands: true })], [1, 1, 3]);
});

test('areaCounts adds the neighbours', () => {
  assert.deepEqual([...areaCounts(Int32Array.from([1, 1, 3]), hexes)], [2, 5, 4]);
});

test('weightedScores gives neighbours half weight', () => {
  assert.equal(NEIGHBOR_WEIGHT, 0.5);
  assert.deepEqual([...weightedScores(Int32Array.from([1, 1, 3]), hexes)], [1.5, 3, 3.5]);
  assert.deepEqual([...weightedScores(Int32Array.from([1, 1, 3]), hexes, 1)], [2, 5, 4]);
});

test('classBreaks cut the non-zero scores at the 35th, 60th, 80th, 93rd and 98th percentiles', () => {
  assert.deepEqual(CLASS_PERCENTILES, [35, 60, 80, 93, 98]);
  const hundred = Array.from({ length: 100 }, (_, k) => k + 1);   // 1..100
  assert.deepEqual(classBreaks(hundred), [35, 60, 80, 93, 98]);
  // Zero scores take no part.
  assert.deepEqual(classBreaks([0, 0, ...hundred, 0]), [35, 60, 80, 93, 98]);
});

test('classBreaks put few locations in the dark classes', () => {
  const scores = Array.from({ length: 1000 }, (_, k) => k + 1);
  const breaks = classBreaks(scores);
  const sizes = [0, 0, 0, 0, 0, 0, 0];
  for (const s of scores) sizes[classOf(s, breaks)]++;
  assert.deepEqual(sizes, [0, 350, 250, 200, 130, 50, 20]);
});

test('classBreaks keep sparse maps pale: breaks 2 to 5 are never below 1, 2, 3 and 4', () => {
  // Raw percentiles would be [0.5, 0.5, 1, 1.5, 1.5].
  const breaks = classBreaks([0, 0.5, 0.5, 0.5, 1, 1.5, 0]);
  assert.deepEqual(breaks, [0.5, 1, 2, 3, 4]);
  // Only a neighbour's incident: class 1, which the map leaves unshaded.
  // One incident here: the palest shade. The darkest needs a score above 4.
  assert.deepEqual(
    [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5].map(s => classOf(s, breaks)),
    [0, 1, 2, 3, 3, 4, 4, 5, 5, 6],
  );
});

test('classBreaks never leave a whole incident unshaded unless the first break is above 1', () => {
  // The 35th percentile is exactly 1: without the rule, a hexagon with one
  // incident of its own would fall in the unshaded class.
  const breaks = classBreaks([0.5, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  assert.equal(breaks[0], 0.5);
  assert.equal(classOf(0.5, breaks), 1);
  assert.equal(classOf(1, breaks), 2);
  // A busier selection keeps its 35th percentile as the first break.
  assert.equal(classBreaks(Array.from({ length: 100 }, (_, k) => k + 1))[0], 35);
});

test('classBreaks leaves percentiles above the floors unchanged', () => {
  // Only the breaks below their floor move.
  assert.deepEqual(classBreaks([0.5, 0.5, 3, 10, 20]), [0.5, 3, 10, 20, 20]);
  assert.deepEqual(classBreaks([2, 2, 3, 10, 20]), [2, 3, 10, 20, 20]);
});

test('classBreaks still returns Infinity for no scores at all', () => {
  const none = [Infinity, Infinity, Infinity, Infinity, Infinity];
  assert.deepEqual(classBreaks([]), none);
  assert.deepEqual(classBreaks([0, 0]), none);
  assert.deepEqual(classBreaks(Float64Array.from([0, 0, 0])), none);
});

test('classOf maps a score to 0 (none) or 1 to 6', () => {
  const breaks = [2, 4, 6, 8, 10];
  assert.deepEqual([0, 1, 2, 3, 4, 5, 8, 9, 10, 11].map(s => classOf(s, breaks)), [0, 1, 1, 2, 2, 3, 4, 5, 5, 6]);
  // Heavy ties at the bottom stay in the lightest class.
  assert.equal(classOf(0.5, [0.5, 0.5, 0.5, 1, 1]), 1);
  assert.equal(classOf(1.5, [0.5, 0.5, 0.5, 1, 1]), 6);
});

test('breaks from all bands do not move when a band is turned off', () => {
  const night = { ...all, bands: [false, false, false, true] };
  const breaksAll = classBreaks(weightedScores(ownCounts(inc, 3, all), hexes));
  const breaksNight = classBreaks(weightedScores(ownCounts(inc, 3, night, { allBands: true }), hexes));
  assert.deepEqual(breaksNight, breaksAll);
});

test('percentileOf is the share of cells with a lower score', () => {
  const scores = [1.5, 3, 3.5];
  assert.deepEqual([0, 1, 2].map(i => percentileOf(scores, i)), [0, 33, 66]);
});

test('percentileOf is exact for every rank among 100 cells', () => {
  const scores = Array.from({ length: 100 }, (_, k) => k);
  assert.deepEqual(scores.map((_, i) => percentileOf(scores, i)), scores);
});

test('canRank needs at least half the cells to have a score', () => {
  assert.equal(canRank([0, 1, 2, 3]), true);
  assert.equal(canRank([0, 0, 2, 3]), true);       // exactly half are zero
  assert.equal(canRank([0, 0, 0, 3]), false);
  assert.equal(canRank(Float64Array.from([0, 0, 0])), false);
  assert.equal(canRank([]), false);
});

test('summarize citywide', () => {
  const s = summarize(inc, all, null, starts);
  assert.equal(s.total, 5);
  assert.deepEqual(s.byOffense, [1, 0, 0, 4, 0, 0, 0, 0, 0]);
  assert.deepEqual(s.byBand, [2, 1, 1, 1]);
  assert.deepEqual(s.byYear, [{ year: 2022, count: 1 }, { year: 2023, count: 1 }, { year: 2024, count: 3 }]);
});

test('summarize: band chart ignores the band filter, year chart ignores the period', () => {
  const f = { ...all, bands: [true, false, false, false], dayTo: 500 };
  const s = summarize(inc, f, null, starts);
  assert.equal(s.total, 1);
  assert.deepEqual(s.byBand, [1, 1, 0, 0]);
  assert.deepEqual(s.byYear.map(y => y.count), [1, 0, 1]);
});

test('summarize can be limited to a set of cells', () => {
  assert.equal(summarize(inc, all, new Set([2]), starts).total, 3);
  assert.equal(summarize(inc, all, new Set([0, 1]), starts).total, 2);
});

test('nearestHex finds the closest centre and its distance in metres', () => {
  const near = nearestHex(hexes, 38.9001, -77.03);
  assert.equal(near.index, 0);
  assert.ok(near.meters > 5 && near.meters < 20);
  assert.ok(nearestHex(hexes, 39.5, -77.03).meters > 300);
});
