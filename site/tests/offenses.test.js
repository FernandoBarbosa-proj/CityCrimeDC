import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OFFENSE_NOTES } from '../js/offenses.js';

test('every offense the pipeline writes has a description, and nothing else does', () => {
  // The labels come from the OFFENSES table in pipeline/build_data.py.
  const source = readFileSync(new URL('../../pipeline/build_data.py', import.meta.url), 'utf8');
  const table = source.slice(source.indexOf('OFFENSES = ('), source.indexOf('# Four equal six-hour bands'));
  const labels = [...table.matchAll(/\("([^"]+)", "(?:violent|property)"\)/g)].map(m => m[1]);
  assert.equal(labels.length, 9);
  assert.deepEqual(Object.keys(OFFENSE_NOTES), labels);
  for (const note of Object.values(OFFENSE_NOTES)) assert.match(note, /^[A-Z].{30,}\.$/);
});
