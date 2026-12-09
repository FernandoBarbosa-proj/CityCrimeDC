import { CLASS_PERCENTILES } from './aggregate.js';
import { el } from './dom.js';
import { startTimeout } from './timeout.js';

// `maplibregl` is a global from vendor/maplibre-gl.js.
const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
const BLANK_STYLE = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#f2f2f0' } }],
};
const DC_BOUNDS = [[-77.12, 38.79], [-76.91, 39.0]];

// One hue, light to dark: classes 2 to 6. Class 1, the lowest, is left unshaded
// like the hexagons with no score, which keeps the quiet parts of the map clean.
export const RAMP = ['#cdadf4', '#b07ae9', '#8d52c5', '#643290', '#33134e'];
// Class 1 gets a thin outline instead of a fill, so that visitors can see the
// grid continues, and can be clicked, where there is little crime.
const OUTLINE = '#9b98a6';   // light gray, kept faint so that it does not compete with the shading

export function renderLegend(root) {
  root.replaceChildren(
    el('div', { class: 'legend-ramp' }, [
      el('span', { text: 'Lower' }),
      el('span', { class: 'swatches' }, [
        el('span', { class: 'swatch outline', style: `border-color:${OUTLINE}` }),
        ...RAMP.map(color => el('span', { class: 'swatch', style: `background:${color}` })),
      ]),
      el('span', { text: 'Higher' }),
    ]),
    el('p', {
      class: 'legend-note',
      text: 'Compares DC locations for the current filters; nearby incidents count at half weight. '
        + `Outline only: few incidents. Darkest: at most the top ${100 - CLASS_PERCENTILES.at(-1)}%.`,
    }),
  );
}

// If the basemap cannot be fetched, the hexagons still draw on a plain background.
// Exported so the page can start fetching the style while the data loads.
export async function resolveStyle() {
  const timeout = startTimeout(8000);
  try {
    const response = await fetch(STYLE_URL, { signal: timeout.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (err) {
    console.warn('basemap unavailable, using a blank background', err);
    return BLANK_STYLE;
  } finally {
    timeout.clear();
  }
}

// style: a promise from resolveStyle(), if the caller started the fetch early.
export async function createMap(container, hexes, { onSelect, describe, style = resolveStyle() }) {
  const resolved = await style;
  const map = new maplibregl.Map({
    container,
    style: resolved,
    bounds: DC_BOUNDS,
    fitBoundsOptions: { padding: 20 },
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
  // A style that downloads but that MapLibre rejects never fires style.load, only
  // error. No timer here: style.load waits on animation frames, which background
  // tabs pause.
  const ok = await new Promise(resolve => {
    const onError = () => resolve(false);
    map.once('error', onError);
    map.once('style.load', () => { map.off('error', onError); resolve(true); });
  });
  if (!ok) {
    console.warn('basemap style rejected, using a blank background');
    map.setStyle(BLANK_STYLE, { diff: false });
    await new Promise(resolve => map.once('style.load', resolve));
  }

  // Feature ids are index + 1, so that no feature has the id 0.
  map.addSource('hexes', {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: hexes.map((hex, i) => ({
        type: 'Feature',
        id: i + 1,
        properties: {},
        geometry: { type: 'Polygon', coordinates: [[...hex.b, hex.b[0]]] },
      })),
    },
  });
  const cls = ['coalesce', ['feature-state', 'cls'], 0];
  const firstLabel = map.getStyle().layers.find(layer => layer.type === 'symbol')?.id;
  map.addLayer({
    id: 'hex-fill',
    type: 'fill',
    source: 'hexes',
    paint: {
      'fill-color': ['match', cls, ...RAMP.flatMap((color, k) => [k + 2, color]), 'rgba(0,0,0,0)'],
      'fill-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0.9, 15, 0.6],
    },
  }, firstLabel);
  map.addLayer({
    id: 'hex-outline',
    type: 'line',
    source: 'hexes',
    paint: {
      'line-color': OUTLINE,
      'line-width': 0.5,
      'line-opacity': ['case', ['==', cls, 1], 0.4, 0],
    },
  }, firstLabel);
  map.addLayer({
    id: 'hex-selected',
    type: 'line',
    source: 'hexes',
    paint: {
      'line-color': '#191919',
      'line-width': ['case', ['boolean', ['feature-state', 'sel'], false], 3, 0],
    },
  }, firstLabel);

  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 8 });
  map.on('mousemove', 'hex-fill', event => {
    map.getCanvas().style.cursor = 'pointer';
    popup.setLngLat(event.lngLat).setDOMContent(describe(event.features[0].id - 1)).addTo(map);
  });
  map.on('mouseleave', 'hex-fill', () => {
    map.getCanvas().style.cursor = '';
    popup.remove();
  });
  map.on('click', 'hex-fill', event => onSelect(event.features[0].id - 1));

  let selected = null;
  return {
    blank: resolved === BLANK_STYLE || !ok,
    setClasses(classes) {
      for (let i = 0; i < classes.length; i++) {
        map.setFeatureState({ source: 'hexes', id: i + 1 }, { cls: classes[i] });
      }
    },
    setSelected(i) {
      if (selected !== null) map.setFeatureState({ source: 'hexes', id: selected + 1 }, { sel: false });
      selected = i;
      if (i !== null) map.setFeatureState({ source: 'hexes', id: i + 1 }, { sel: true });
    },
    focus(i) {
      map.flyTo({ center: [hexes[i].c[1], hexes[i].c[0]], zoom: Math.max(map.getZoom(), 14) });
    },
  };
}
