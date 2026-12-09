import { el } from './dom.js';
import { presetRange, monthIndexOfDay, monthStartDay, monthEndDay, formatMonth } from './dates.js';
import { PRESETS } from './state.js';

const GROUPS = [
  ['Violent', group => group === 'violent'],
  ['Property', group => group === 'property'],
  ['All', () => true],
];
const PRESET_LABELS = [['12', '12 months'], ['24', '24 months'], ['all', 'Since 2022']];

export function createFilters(root, meta, state, onChange) {
  const lastMonth = monthIndexOfDay(meta.last_day);

  const groupButtons = GROUPS.map(([label, test]) => {
    const wanted = meta.offenses.map(o => test(o.group));
    const button = el('button', {
      type: 'button', class: 'chip', text: label,
      onclick: () => { state.offenses = [...wanted]; changed(); },
    });
    return { button, wanted };
  });

  const offenseBoxes = meta.offenses.map((offense, i) => {
    const box = el('input', { type: 'checkbox', onchange: () => { state.offenses[i] = box.checked; changed(); } });
    return { box, label: el('label', { class: 'check' }, [box, el('span', { text: offense.label })]) };
  });

  const bandButtons = meta.bands.map((band, i) => el('button', {
    type: 'button', class: 'chip',
    onclick: () => {
      const next = [...state.bands];
      next[i] = !next[i];
      if (!next.some(Boolean)) return; // keep at least one band on
      state.bands = next;
      changed();
    },
  }, [band.label, ' ', el('small', { text: band.hours })]));

  const presetButtons = PRESET_LABELS.map(([key, label]) => ({
    key,
    button: el('button', {
      type: 'button', class: 'chip', text: label,
      onclick: () => {
        state.preset = key;
        Object.assign(state, presetRange(meta.last_day, PRESETS[key]));
        changed();
      },
    }),
  }));

  const slider = (name, moved) => el('input', {
    type: 'range', min: 0, max: lastMonth, step: 1, 'aria-label': name, oninput: moved,
  });
  const from = slider('From month', () => customRange('from'));
  const to = slider('To month', () => customRange('to'));
  const rangeLabel = el('span', { class: 'range-label' });

  function customRange(moved) {
    let a = Number(from.value);
    let b = Number(to.value);
    if (a > b) { if (moved === 'from') b = a; else a = b; }
    state.preset = 'custom';
    state.dayFrom = monthStartDay(a);
    state.dayTo = Math.min(monthEndDay(b), meta.last_day);
    changed();
  }

  function sync() {
    for (const { button, wanted } of groupButtons) {
      button.setAttribute('aria-pressed', String(wanted.every((on, i) => on === state.offenses[i])));
    }
    offenseBoxes.forEach(({ box }, i) => { box.checked = state.offenses[i]; });
    bandButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(state.bands[i])));
    for (const { key, button } of presetButtons) {
      button.setAttribute('aria-pressed', String(state.preset === key));
    }
    const a = monthIndexOfDay(state.dayFrom);
    const b = monthIndexOfDay(state.dayTo);
    from.value = a;
    to.value = b;
    from.setAttribute('aria-valuetext', formatMonth(a));
    to.setAttribute('aria-valuetext', formatMonth(b));
    rangeLabel.textContent = `${formatMonth(a)} – ${formatMonth(b)}`;
  }

  function changed() {
    sync();
    onChange();
  }

  const group = (id, title, rows) => el('div', { class: 'filter-group', role: 'group', 'aria-labelledby': id }, [
    el('h2', { id, text: title }),
    ...rows,
  ]);
  root.replaceChildren(
    group('filter-crime-type', 'Crime type', [
      el('div', { class: 'row' }, groupButtons.map(g => g.button)),
      el('div', { class: 'row' }, offenseBoxes.map(o => o.label)),
    ]),
    group('filter-time-of-day', 'Time of day', [el('div', { class: 'row' }, bandButtons)]),
    group('filter-period', 'Period', [
      el('div', { class: 'row' }, presetButtons.map(p => p.button)),
      el('div', { class: 'row' }, [from, to, rangeLabel]),
    ]),
  );
  sync();
}
