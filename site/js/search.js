import { nearestHex } from './aggregate.js';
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

// Runs only when the form is submitted, never while typing.
export function createSearch(form, input, message, { hexes, onFound }) {
  let latest = 0;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const query = input.value.trim();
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
