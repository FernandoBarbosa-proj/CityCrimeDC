async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

export async function loadData(base = 'data/') {
  const [meta, hexFile, raw] = await Promise.all([
    getJson(base + 'meta.json'),
    getJson(base + 'hexes.json'),
    getJson(base + 'incidents.json'),
  ]);
  // Day numbers count from this date; dates.js assumes it.
  if (meta.epoch !== '2022-01-01') throw new Error(`meta.json: unexpected epoch ${meta.epoch}, expected 2022-01-01`);
  const inc = {
    hex: Int16Array.from(raw.hex),
    offense: Uint8Array.from(raw.offense),
    band: Uint8Array.from(raw.band),
    day: Uint16Array.from(raw.day),
  };
  return { meta, hexes: hexFile.cells, inc };
}
