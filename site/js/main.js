import { loadData } from './data.js';
import { ownCounts, areaCounts, weightedScores, classBreaks, classOf, percentileOf, summarize } from './aggregate.js';
import { formatDay, yearStarts } from './dates.js';
import { decodeState, encodeState } from './state.js';
import { createMap, renderLegend } from './map.js';
import { createFilters } from './filters.js';
import { renderPanel } from './panel.js';
import { createSearch } from './search.js';
import { el, fmt } from './dom.js';

function fatal(message) {
  const box = document.getElementById('fatal');
  box.textContent = message;
  box.hidden = false;
  document.querySelector('.layout').hidden = true;
  document.getElementById('filters').hidden = true;
}

function renderFooter(root, meta) {
  const link = (text, href) => el('a', { href, target: '_blank', rel: 'noopener', text });
  root.replaceChildren(
    el('p', {}, [
      `Data through ${formatDay(meta.last_day)}. Source: `,
      link('DC Open Data, Metropolitan Police Department', 'https://opendata.dc.gov/'),
      '. Address search by ',
      link('OpenStreetMap Nominatim', 'https://nominatim.openstreetmap.org/'),
      ', © OpenStreetMap contributors.',
    ]),
    el('p', { text: 'The map shows where reported crime occurs, not the risk per resident: areas with many visitors appear darker.' }),
    el('p', { text: 'Time of day is when the crime began. For thefts discovered later it is the victim’s estimate.' }),
  );
}

async function start() {
  let data;
  try {
    data = await loadData();
  } catch (err) {
    console.error(err);
    fatal('The crime data could not be loaded. Please try again later.');
    return;
  }
  const { meta, hexes, inc } = data;
  const state = decodeState(location.hash, meta, hexes);
  const starts = yearStarts(meta.last_day);
  const panel = document.getElementById('panel');
  let own = new Int32Array(hexes.length);
  let area = own;
  let map = null;

  const describe = i => el('div', { class: 'tip' }, [
    el('strong', { text: hexes[i].name || 'Washington, DC' }),
    el('div', { text: `${fmt(own[i])} here · ${fmt(area[i])} within about 500 m` }),
  ]);
  const select = i => {
    state.selected = i;
    render();
  };

  function render() {
    if (!map) return;
    own = ownCounts(inc, hexes.length, state);
    area = areaCounts(own, hexes);
    const scores = weightedScores(own, hexes);
    const breaks = classBreaks(weightedScores(ownCounts(inc, hexes.length, state, { allBands: true }), hexes));
    map.setClasses(Uint8Array.from(scores, score => classOf(score, breaks)));
    map.setSelected(state.selected);
    const i = state.selected;
    const cells = i === null ? null : new Set([i, ...hexes[i].n]);
    renderPanel(panel, {
      meta,
      state,
      summary: summarize(inc, state, cells, starts),
      location: i === null ? null : {
        name: hexes[i].name, own: own[i], area: area[i], percentile: percentileOf(scores, i),
      },
      onClose: () => select(null),
    });
    history.replaceState(null, '', '#' + encodeState(state, hexes));
  }

  renderLegend(document.getElementById('legend'));
  renderFooter(document.getElementById('footer'), meta);
  createFilters(document.getElementById('filters'), meta, state, render);
  createSearch(
    document.getElementById('search'),
    document.getElementById('search-input'),
    document.getElementById('search-msg'),
    { hexes, onFound: i => { select(i); if (map) map.focus(i); } },
  );
  map = await createMap('map', hexes, { onSelect: select, describe });
  render();
  if (state.selected !== null) map.focus(state.selected);
}

start().catch(err => {
  console.error(err);
  fatal('The map could not be loaded. Please try again later.');
});
