import { el, fmt } from './dom.js';

// rows: [{ label, value, muted?, partial? }]
function bars(rows) {
  const max = Math.max(1, ...rows.map(row => row.value));
  return el('div', { class: 'bars' }, rows.map(row => el('div', {
    class: 'bar-row' + (row.muted ? ' muted' : ''),
    title: `${row.label}: ${fmt(row.value)}`,
  }, [
    el('span', { class: 'bar-label', text: row.label }),
    el('span', { class: 'bar-track' }, [
      el('span', {
        class: 'bar-fill' + (row.partial ? ' partial' : ''),
        style: `width: calc((100% - 3.5rem) * ${row.value / max})`,
      }),
      el('span', { class: 'bar-value', text: fmt(row.value) }),
    ]),
  ])));
}

export function renderPanel(root, { meta, state, summary, location, onClose }) {
  const head = location
    ? [
        el('div', { class: 'panel-head' }, [
          el('h2', { text: location.name || 'Selected location' }),
          el('button', {
            type: 'button', class: 'close', text: 'Citywide', 'aria-label': 'Back to citywide view', onclick: onClose,
          }),
        ]),
        el('p', { class: 'headline' }, [
          el('strong', { text: fmt(location.own) }), ' in this hexagon · ',
          el('strong', { text: fmt(location.area) }), ' within about 500 m',
        ]),
        el('p', {
          class: 'compare',
          text: location.ranked
            ? `Higher than ${location.percentile}% of DC locations`
            : 'Too few incidents match these filters to rank locations.',
        }),
      ]
    : [
        el('h2', { text: 'Citywide' }),
        el('p', { class: 'headline' }, [el('strong', { text: fmt(summary.total) }), ' incidents match the filters']),
      ];

  const offenseRows = meta.offenses
    .map((offense, i) => ({ label: offense.label, value: summary.byOffense[i], on: state.offenses[i] }))
    .filter(row => row.on);
  const bandRows = meta.bands.map((band, i) => ({
    label: `${band.label} (${band.hours})`, value: summary.byBand[i], muted: !state.bands[i],
  }));
  const last = summary.byYear.length - 1;
  const yearRows = summary.byYear.map((entry, i) => ({
    label: i === last ? `${entry.year} so far` : String(entry.year), value: entry.count, partial: i === last,
  }));
  const scope = location ? ' (within about 500 m)' : '';

  root.replaceChildren(
    ...head,
    el('h3', { text: 'By offense' + scope }),
    offenseRows.length ? bars(offenseRows) : el('p', { text: 'No crime type is selected.' }),
    el('h3', { text: 'By time of day' + scope }),
    bars(bandRows),
    el('p', { class: 'chart-note', text: 'Day covers 12 hours; Evening and Late night cover 6 each.' }),
    el('h3', { text: 'By year since 2022 (all years)' + scope }),
    bars(yearRows),
  );
}
