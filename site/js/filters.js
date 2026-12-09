import { el } from './dom.js';
import { presetRange, monthIndexOfDay, monthStartDay, monthEndDay, formatMonth } from './dates.js';
import { PRESETS } from './state.js';

const GROUPS = [
  ['Violent', group => group === 'violent'],
  ['Property', group => group === 'property'],
  ['All', () => true],
];
const PRESET_LABELS = [['12', '12 months'], ['24', '24 months'], ['all', 'Since 2022']];

// Day and Night switch two of the four time bands (Morning, Afternoon, Evening,
// Late night) at once. They only make sense with exactly those four bands.
const STANDARD_BANDS = ['Morning', 'Afternoon', 'Evening', 'Late night'];
const BAND_GROUPS = [
  ['day', 'Day', '6 a.m.–6 p.m.', [0, 1]],
  ['night', 'Night', '6 p.m.–6 a.m.', [2, 3]],
];
const bandsOf = key => BAND_GROUPS.find(group => group[0] === key)[3];

// 'all', 'day' or 'night' when exactly those bands are on, else null.
export function bandGroupOf(bands) {
  if (bands.every(Boolean)) return 'all';
  if (bands.length !== 4) return null;
  for (const [key, , , indices] of BAND_GROUPS) {
    if (bands.every((on, i) => on === indices.includes(i))) return key;
  }
  return null;
}

// Whether both bands of 'day' or 'night' are on. Both are on by default.
export function isBandGroupOn(bands, key) {
  return bandsOf(key).every(i => bands[i]);
}

// The bands after pressing Day or Night: its two bands go off when both were
// on, and on otherwise. Pressing never leaves every band off.
export function toggleBandGroup(bands, key) {
  const indices = bandsOf(key);
  const turnOn = !isBandGroupOn(bands, key);
  const next = bands.map((on, i) => (indices.includes(i) ? turnOn : on));
  return next.some(Boolean) ? next : [...bands];
}

function hasStandardBands(meta) {
  return meta.bands.length === STANDARD_BANDS.length
    && meta.bands.every((band, i) => band.label === STANDARD_BANDS[i]);
}

function rangeText(state) {
  return `${formatMonth(monthIndexOfDay(state.dayFrom))} – ${formatMonth(monthIndexOfDay(state.dayTo))}`;
}

// One line for the collapsed filter box, e.g. "Filters: Violent · All day · 24 months".
export function describeFilters(state, meta) {
  const group = GROUPS.find(([, test]) => meta.offenses.every((o, i) => test(o.group) === state.offenses[i]));
  const ticked = meta.offenses.filter((_, i) => state.offenses[i]);
  let crime;
  if (group) crime = group[0] === 'All' ? 'All crime' : group[0];
  else if (ticked.length === 0) crime = 'No offense types';
  else if (ticked.length === 1) crime = ticked[0].label;
  else crime = `${ticked.length} offense types`;

  const words = hasStandardBands(meta) ? { all: 'All day', day: 'Day', night: 'Night' } : { all: 'All day' };
  const time = words[bandGroupOf(state.bands)]
    ?? meta.bands.filter((_, i) => state.bands[i]).map(b => b.label).join(', ');

  const preset = PRESET_LABELS.find(([key]) => key === state.preset);
  const period = preset ? preset[1] : rangeText(state);
  return `Filters: ${crime} · ${time} · ${period}`;
}

// summary: optional element that shows describeFilters() for the current state.
export function createFilters(root, meta, state, onChange, { summary = null } = {}) {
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

  const bandGroupButtons = !hasStandardBands(meta) ? [] : BAND_GROUPS.map(([key, label, hours]) => ({
    key,
    button: el('button', {
      type: 'button', class: 'chip',
      onclick: () => { state.bands = toggleBandGroup(state.bands, key); changed(); },
    }, [label, ' ', el('small', { text: hours })]),
  }));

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
    for (const { key, button } of bandGroupButtons) {
      button.setAttribute('aria-pressed', String(isBandGroupOn(state.bands, key)));
    }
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
    rangeLabel.textContent = rangeText(state);
    if (summary) summary.textContent = describeFilters(state, meta);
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
      // A break between the violent and the property offenses; the style sheet
      // uses it only where the checkboxes would wrap anyway.
      el('div', { class: 'row' }, offenseBoxes.flatMap((o, i) => (
        i > 0 && meta.offenses[i].group !== meta.offenses[i - 1].group
          ? [el('span', { class: 'row-break' }), o.label]
          : [o.label]
      ))),
    ]),
    group('filter-period', 'Period', [
      el('div', { class: 'row' }, presetButtons.map(p => p.button)),
      el('div', { class: 'row' }, [from, to, rangeLabel]),
    ]),
    group('filter-time-of-day', 'Time of day', [
      bandGroupButtons.length ? el('div', { class: 'row' }, bandGroupButtons.map(g => g.button)) : null,
      el('div', { class: 'row' }, bandButtons),
    ]),
  );
  sync();
}
