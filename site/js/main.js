import { loadData } from './data.js';
import {
  ownCounts, areaCounts, weightedScores, classBreaks, classOf, percentileOf, canRank, summarize,
} from './aggregate.js';
import { formatDay, yearStarts } from './dates.js';
import { decodeState, encodeState } from './state.js';
import { createMap, renderLegend, resolveStyle } from './map.js';
import { createFilters } from './filters.js';
import { renderPanel } from './panel.js';
import { createSearch } from './search.js';
import { el, fmt } from './dom.js';
import { OFFENSE_NOTES } from './offenses.js';

function fatal(message) {
  const box = document.getElementById('fatal');
  box.textContent = message;
  box.hidden = false;
  document.querySelector('.layout').hidden = true;
  document.getElementById('filters-box').hidden = true;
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
    // The two sections share a name, so that opening one closes the other.
    el('details', { class: 'about', name: 'about' }, [
      el('summary', { text: 'About this data' }),
      el('p', { text: 'The map shows where reported crime occurs, not the risk per resident: areas with many visitors appear darker.' }),
      el('p', { text: 'Time of day is when the crime began. For thefts discovered later it is the victim’s estimate.' }),
      el('p', { text: 'Only incidents reported inside DC are counted, so locations on the city’s edge look quieter than they are.' }),
      el('p', { text: 'The data covers nine serious offense types; simple assault, vandalism and drug offenses are not included.' }),
      el('p', { text: 'Address suggestions come from the block addresses in the crime data and are matched in your browser; a block appears only if a crime was reported there since 2022. Pressing Go sends the search to OpenStreetMap’s Nominatim service. Map tiles are loaded from OpenFreeMap. This site sets no cookies and runs no analytics.' }),
      el('p', { text: 'Reported times are often rounded, with a surplus at exactly midnight and noon, so treat time of day as approximate.' }),
    ]),
    el('details', { class: 'about', name: 'about' }, [
      el('summary', { text: 'About types of registered crimes' }),
      el('dl', { class: 'offense-notes' }, meta.offenses.flatMap(offense => (OFFENSE_NOTES[offense.label] ? [
        el('dt', { text: offense.label }),
        el('dd', { text: OFFENSE_NOTES[offense.label] }),
      ] : []))),
      el('p', {}, [
        'Summarized from the Metropolitan Police Department’s definitions of the DC Code index offenses (',
        link('MPD annual reports', 'https://mpdc.dc.gov/page/mpd-annual-reports'),
        '). These are DC’s own legal categories and differ from the FBI’s.',
      ]),
    ]),
    el('p', { class: 'credit', text: 'Created by Fernando C. Barbosa' }),
  );
}

async function start() {
  // On a phone the filter box starts closed, so the map is near the top. This
  // runs before the map is created; later the visitor opens and closes it.
  const filtersBox = document.getElementById('filters-box');
  const phone = matchMedia('(max-width: 800px)');
  if (phone.matches) filtersBox.open = false;
  // Closed at phone width and open wider (where the summary is hidden, so a closed
  // box could not be reopened), whichever way the window is resized.
  phone.addEventListener('change', () => { filtersBox.open = !phone.matches; });
  // Fetch the basemap style while the data loads; resolveStyle() never rejects.
  const style = resolveStyle();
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

  // Runs before the map is ready too: the panel and the hash do not need it.
  function render() {
    own = ownCounts(inc, hexes.length, state);
    area = areaCounts(own, hexes);
    const scores = weightedScores(own, hexes);
    if (map) {
      const breaks = classBreaks(weightedScores(ownCounts(inc, hexes.length, state, { allBands: true }), hexes));
      map.setClasses(Uint8Array.from(scores, score => classOf(score, breaks)));
      map.setSelected(state.selected);
    }
    const i = state.selected;
    const cells = i === null ? null : new Set([i, ...hexes[i].n]);
    renderPanel(panel, {
      meta,
      state,
      summary: summarize(inc, state, cells, starts),
      location: i === null ? null : {
        name: hexes[i].name, own: own[i], area: area[i], percentile: percentileOf(scores, i), ranked: canRank(scores),
      },
      onClose: () => select(null),
    });
    try {
      history.replaceState(null, '', '#' + encodeState(state, hexes));
    } catch {
      // Safari throws after 100 calls in 30 s, e.g. while a slider is dragged.
    }
  }

  renderLegend(document.getElementById('legend'));
  renderFooter(document.getElementById('footer'), meta);
  createFilters(document.getElementById('filters'), meta, state, render, {
    summary: filtersBox.querySelector('summary'),
  });
  createSearch(
    document.getElementById('search'),
    document.getElementById('search-input'),
    document.getElementById('search-msg'),
    {
      hexes,
      list: document.getElementById('search-list'),
      onFound: i => { select(i); if (map) map.focus(i); },
    },
  );
  render();
  map = await createMap('map', hexes, { onSelect: select, describe, style });
  if (map.blank) {
    document.querySelector('.map-wrap').append(
      el('p', { class: 'map-note', text: 'Street map unavailable. Showing crime data only.' }),
    );
  }
  render();
  if (state.selected !== null) map.focus(state.selected);
}

// A shared link pasted into a tab that already shows the page changes only the
// hash. replaceState() does not fire hashchange, so this cannot loop.
window.addEventListener('hashchange', () => location.reload());

start().catch(err => {
  console.error(err);
  fatal('The map could not be loaded. Please try again later.');
});
