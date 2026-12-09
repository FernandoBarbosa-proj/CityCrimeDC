import { presetRange } from './dates.js';

export const PRESETS = { '12': 12, '24': 24, all: null };

export function defaultState(meta) {
  return {
    offenses: meta.offenses.map(o => o.group === 'violent'),
    bands: meta.bands.map(() => true),
    preset: '24',
    ...presetRange(meta.last_day, 24),
    selected: null,
  };
}

// The hash uses one digit per offense/band index, so it supports at most 10 of each.
const indices = flags => flags.map((on, i) => (on ? i : '')).join('');

function flagsFrom(text, length) {
  const out = new Array(length).fill(false);
  for (const ch of text) out[Number(ch)] = true;
  return out;
}

export function encodeState(state, hexes) {
  const period = state.preset === 'custom' ? `c${state.dayFrom}-${state.dayTo}` : state.preset;
  const parts = [`o=${indices(state.offenses)}`, `b=${indices(state.bands)}`, `p=${period}`];
  if (state.selected !== null) parts.push(`h=${hexes[state.selected].id}`);
  return parts.join('&');
}

export function decodeState(hash, meta, hexes) {
  const state = defaultState(meta);
  const q = new URLSearchParams(hash.replace(/^#/, ''));

  const o = q.get('o');
  if (o !== null && new RegExp(`^[0-${meta.offenses.length - 1}]*$`).test(o)) {
    state.offenses = flagsFrom(o, meta.offenses.length);
  }
  const b = q.get('b');
  if (b !== null && new RegExp(`^[0-${meta.bands.length - 1}]+$`).test(b)) {
    state.bands = flagsFrom(b, meta.bands.length);
  }
  const p = q.get('p');
  if (p !== null && Object.prototype.hasOwnProperty.call(PRESETS, p)) {
    state.preset = p;
    Object.assign(state, presetRange(meta.last_day, PRESETS[p]));
  } else if (p !== null) {
    const m = /^c(\d+)-(\d+)$/.exec(p);
    if (m && Number(m[1]) <= Number(m[2]) && Number(m[2]) <= meta.last_day) {
      state.preset = 'custom';
      state.dayFrom = Number(m[1]);
      state.dayTo = Number(m[2]);
    }
  }
  const h = q.get('h');
  if (h !== null) {
    const index = hexes.findIndex(x => x.id === h);
    if (index >= 0) state.selected = index;
  }
  return state;
}
