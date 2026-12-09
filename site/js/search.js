import { nearestHex } from './aggregate.js';

const ENDPOINT = 'https://nominatim.openstreetmap.org/search';
const DC_VIEWBOX = '-77.12,39.0,-76.91,38.79'; // left, top, right, bottom
export const MAX_DISTANCE_M = 300;

export async function geocode(query) {
  const params = new URLSearchParams({
    q: `${query}, Washington, DC`,
    format: 'jsonv2',
    limit: '1',
    countrycodes: 'us',
    viewbox: DC_VIEWBOX,
    bounded: '1',
  });
  const response = await fetch(`${ENDPOINT}?${params}`, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const hits = await response.json();
  if (!hits.length) return null;
  return { lat: Number(hits[0].lat), lng: Number(hits[0].lon) };
}

// Runs only when the form is submitted, never while typing.
export function createSearch(form, input, message, { hexes, onFound }) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const query = input.value.trim();
    if (!query) return;
    message.textContent = 'Searching…';
    try {
      const hit = await geocode(query);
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
      console.error(err);
      message.textContent = 'Address search is unavailable right now.';
    }
  });
}
