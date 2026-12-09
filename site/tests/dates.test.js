import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dayToDate, utcToDay, yearStarts, presetRange,
  monthIndexOfDay, monthStartDay, monthEndDay, formatDay, formatMonth,
} from '../js/dates.js';

const LAST = 1801; // 2026-12-07

test('day numbers count from 2022-01-01', () => {
  assert.equal(utcToDay(2022, 0, 1), 0);
  assert.equal(utcToDay(2026, 11, 7), LAST);
  assert.equal(dayToDate(LAST).toISOString().slice(0, 10), '2026-12-07');
});

test('yearStarts lists each year through the last day', () => {
  assert.deepEqual(yearStarts(LAST), [
    { year: 2022, startDay: 0 },
    { year: 2023, startDay: 365 },
    { year: 2024, startDay: 730 },
    { year: 2025, startDay: 1096 },
    { year: 2026, startDay: 1461 },
  ]);
});

test('presetRange covers whole months back from the last day', () => {
  assert.deepEqual(presetRange(LAST, 24), { dayFrom: 1072, dayTo: LAST }); // from 2024-12-08
  assert.deepEqual(presetRange(LAST, 12), { dayFrom: 1437, dayTo: LAST }); // from 2025-12-08
  assert.deepEqual(presetRange(LAST, null), { dayFrom: 0, dayTo: LAST });
  assert.deepEqual(presetRange(100, 24), { dayFrom: 0, dayTo: 100 });      // never before day 0
});

test('month helpers', () => {
  assert.equal(monthIndexOfDay(0), 0);
  assert.equal(monthIndexOfDay(LAST), 59);
  assert.equal(monthStartDay(59), 1795);
  assert.equal(monthEndDay(59), 1825);
  assert.equal(monthEndDay(1), 58); // 28 Feb 2022
});

test('formatting', () => {
  assert.equal(formatDay(LAST), 'Dec 7, 2026');
  assert.equal(formatMonth(59), 'Dec 2026');
});
