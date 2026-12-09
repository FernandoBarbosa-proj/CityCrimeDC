import { nearestHex } from './aggregate.js';
import { el } from './dom.js';
import { prepareBlocks, suggest } from './suggest.js';
import { startTimeout } from './timeout.js';

const ENDPOINT = 'https://nominatim.openstreetmap.org/search';
const DC_VIEWBOX = '-77.12,39.0,-76.91,38.79'; // left, top, right, bottom
export const MAX_DISTANCE_M = 300;
const TIMEOUT_MS = 10000;

export async function geocode(query) {
  const params = new URLSearchParams({
    q: `${query}, Washington, DC`,
    format: 'jsonv2',
    limit: '1',
    countrycodes: 'us',
    viewbox: DC_VIEWBOX,
    bounded: '1',
  });
  const timeout = startTimeout(TIMEOUT_MS);
  try {
    const response = await fetch(`${ENDPOINT}?${params}`, {
      headers: { Accept: 'application/json' },
      signal: timeout.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const hits = await response.json();
    if (!hits.length) return null;
    return { lat: Number(hits[0].lat), lng: Number(hits[0].lon) };
  } finally {
    timeout.clear();
  }
}

async function fetchBlocks() {
  const response = await fetch('data/blocks.json');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// Two ways to find a place:
// - while typing, suggestions from the block addresses in the crime data,
//   matched in the browser (nothing is sent anywhere);
// - on Go, or Enter with no suggestion highlighted, a lookup at Nominatim,
//   which knows every address but may only be asked once per search.
// list: the <ul> for suggestions. Without it, or if the block file cannot be
// loaded, the box works as a plain search.
export function createSearch(form, input, message, { hexes, onFound, list = null, loadBlocks = fetchBlocks }) {
  let latest = 0;
  let index = null;      // prepared block index, once loaded
  let loading = null;
  let items = [];
  let active = -1;
  let chosen = null;     // the suggestion last picked, while its text is still in the box

  function close() {
    if (!list) return;
    items = [];
    active = -1;
    list.hidden = true;
    list.replaceChildren();
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function highlight(next) {
    active = next;
    [...list.children].forEach((node, i) => node.setAttribute('aria-selected', String(i === active)));
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', list.children[active].id);
      list.children[active].scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function choose(item) {
    if (item.kind === 'street') {
      // A street alone is not a place: fill it in and offer its blocks.
      input.value = item.text;
      refresh();
      return;
    }
    input.value = item.label;
    chosen = item;
    latest += 1;                 // drop any lookup still on its way
    message.textContent = '';
    close();
    onFound(item.hex);
  }

  function refresh() {
    if (!list || !index) return;
    items = suggest(index, input.value);
    if (!items.length) { close(); return; }
    list.replaceChildren(...items.map((item, i) => el('li', {
      id: `search-option-${i}`, role: 'option', 'aria-selected': 'false',
      // Keep the focus in the box, so that the click is not lost to a blur.
      onmousedown: event => event.preventDefault(),
      onclick: () => choose(item),
    }, item.kind === 'street' ? [item.label, ' ', el('small', { text: 'choose a block' })] : [item.label])));
    active = -1;
    list.hidden = false;
    list.scrollTop = 0;
    input.setAttribute('aria-expanded', 'true');
    input.removeAttribute('aria-activedescendant');
  }

  if (list) {
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', list.id);
    input.setAttribute('aria-expanded', 'false');
    // The block file is fetched the first time the box is used, not at start-up.
    const load = () => {
      loading ??= loadBlocks().then(raw => { index = prepareBlocks(raw); }, err => {
        console.warn('address suggestions unavailable', err);
      });
      return loading;
    };
    input.addEventListener('focus', load);
    input.addEventListener('input', () => { load().then(refresh); });
    input.addEventListener('blur', close);
    input.addEventListener('keydown', event => {
      if (event.key === 'Escape') { close(); return; }
      if (!items.length) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        // From the last suggestion, or the first going up, back to the typed text.
        const next = active + step;
        highlight(next >= items.length || next < -1 ? -1 : next);
      } else if (event.key === 'Enter' && active >= 0) {
        event.preventDefault();
        choose(items[active]);
      }
    });
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    close();
    const query = input.value.trim();
    // Go on a suggestion already picked shows it again, without a lookup.
    if (chosen && query === chosen.label) {
      latest += 1;
      message.textContent = '';
      onFound(chosen.hex);
      return;
    }
    if (!query) {
      message.textContent = '';
      latest += 1;
      return;
    }
    const ticket = ++latest;
    message.textContent = 'Searching…';
    try {
      const hit = await geocode(query);
      if (ticket !== latest) return;
      if (!hit) {
        message.textContent = 'No DC address found for that search.';
        return;
      }
      const near = nearestHex(hexes, hit.lat, hit.lng);
      if (near.meters > MAX_DISTANCE_M) {
        message.textContent = 'That address is outside DC.';
        return;
      }
      message.textContent = '';
      onFound(near.index);
    } catch (err) {
      if (ticket !== latest) return;
      console.error(err);
      message.textContent = 'Address search is unavailable right now.';
    }
  });
}
