import test from 'node:test';
import assert from 'node:assert/strict';
import { describeFilters, bandGroupOf, isBandGroupOn, toggleBandGroup } from '../js/filters.js';
import { defaultState } from '../js/state.js';
import { monthStartDay, monthEndDay } from '../js/dates.js';

const meta = {
  last_day: 1802,
  offenses: [
    ['homicide', 'violent'], ['sex abuse', 'violent'], ['assault w/dangerous weapon', 'violent'], ['robbery', 'violent'],
    ['burglary', 'property'], ['theft/other', 'property'], ['theft f/auto', 'property'],
    ['motor vehicle theft', 'property'], ['arson', 'property'],
  ].map(([label, group]) => ({ label, group })),
  bands: ['Morning', 'Afternoon', 'Evening', 'Late night'].map(label => ({ label, hours: '' })),
};

test('describeFilters: the default view', () => {
  assert.equal(describeFilters(defaultState(meta), meta), 'Filters: Violent · All day · 24 months');
});

test('describeFilters: property crime with one band off', () => {
  const state = {
    ...defaultState(meta),
    offenses: meta.offenses.map(o => o.group === 'property'),
    bands: [true, false, true, true],
    preset: '12',
  };
  assert.equal(describeFilters(state, meta), 'Filters: Property · Morning, Evening, Late night · 12 months');
});

test('describeFilters: one offense, none, several, all', () => {
  const only = i => meta.offenses.map((_, k) => k === i);
  assert.equal(describeFilters({ ...defaultState(meta), offenses: only(0) }, meta), 'Filters: homicide · All day · 24 months');
  const none = meta.offenses.map(() => false);
  assert.equal(describeFilters({ ...defaultState(meta), offenses: none }, meta), 'Filters: No offense types · All day · 24 months');
  const three = meta.offenses.map((_, k) => k === 0 || k === 4 || k === 8);
  assert.equal(describeFilters({ ...defaultState(meta), offenses: three }, meta), 'Filters: 3 offense types · All day · 24 months');
  const all = meta.offenses.map(() => true);
  assert.equal(describeFilters({ ...defaultState(meta), offenses: all, preset: 'all' }, meta), 'Filters: All crime · All day · Since 2022');
});

test('describeFilters: Day and Night name their pairs of bands', () => {
  const at = bands => describeFilters({ ...defaultState(meta), bands }, meta);
  assert.equal(at([true, true, false, false]), 'Filters: Violent · Day · 24 months');
  assert.equal(at([false, false, true, true]), 'Filters: Violent · Night · 24 months');
  assert.equal(at([false, false, false, true]), 'Filters: Violent · Late night · 24 months');
  assert.equal(at([true, false, true, false]), 'Filters: Violent · Morning, Evening · 24 months');
});

test('describeFilters: a different four-band table lists the band labels', () => {
  const other = { ...meta, bands: ['Dawn', 'Day', 'Dusk', 'Night'].map(label => ({ label, hours: '' })) };
  const at = bands => describeFilters({ ...defaultState(other), bands }, other);
  assert.equal(at([true, true, false, false]), 'Filters: Violent · Dawn, Day · 24 months');
  assert.equal(at([false, false, true, true]), 'Filters: Violent · Dusk, Night · 24 months');
  assert.equal(at([true, true, true, true]), 'Filters: Violent · All day · 24 months');
});

test('bandGroupOf names the quick button that matches the bands exactly', () => {
  assert.equal(bandGroupOf([true, true, true, true]), 'all');
  assert.equal(bandGroupOf([true, true, false, false]), 'day');
  assert.equal(bandGroupOf([false, false, true, true]), 'night');
  assert.equal(bandGroupOf([false, false, false, true]), null);
  assert.equal(bandGroupOf([true, false, true, false]), null);
  assert.equal(bandGroupOf([true, true, false]), null);          // not four bands
});

test('isBandGroupOn: Day and Night are on when both of their bands are', () => {
  assert.equal(isBandGroupOn([true, true, true, true], 'day'), true);
  assert.equal(isBandGroupOn([true, true, true, true], 'night'), true);
  assert.equal(isBandGroupOn([true, true, false, false], 'night'), false);
  assert.equal(isBandGroupOn([true, false, true, true], 'day'), false);   // only half of the day
  assert.equal(isBandGroupOn([true, false, true, true], 'night'), true);
});

test('toggleBandGroup: Day and Night switch their two bands off and on', () => {
  // Both start on. Switching Day off leaves the night.
  assert.deepEqual(toggleBandGroup([true, true, true, true], 'day'), [false, false, true, true]);
  assert.deepEqual(toggleBandGroup([true, true, true, true], 'night'), [true, true, false, false]);
  // Switching it back on restores the whole day.
  assert.deepEqual(toggleBandGroup([false, false, true, true], 'day'), [true, true, true, true]);
  assert.deepEqual(toggleBandGroup([true, true, false, false], 'night'), [true, true, true, true]);
  // A half-selected pair is completed, not cleared.
  assert.deepEqual(toggleBandGroup([true, false, true, true], 'day'), [true, true, true, true]);
  assert.deepEqual(toggleBandGroup([true, true, false, true], 'night'), [true, true, true, true]);
});

test('toggleBandGroup never leaves every band off', () => {
  assert.deepEqual(toggleBandGroup([true, true, false, false], 'day'), [true, true, false, false]);
  assert.deepEqual(toggleBandGroup([false, false, true, true], 'night'), [false, false, true, true]);
});

test('describeFilters: a custom period uses the month range', () => {
  const state = { ...defaultState(meta), preset: 'custom', dayFrom: monthStartDay(14), dayTo: monthEndDay(34) };
  assert.equal(describeFilters(state, meta), 'Filters: Violent · All day · Mar 2023 – Nov 2024');
});
