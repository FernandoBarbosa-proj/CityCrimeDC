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
  const inc = {
    hex: Int16Array.from(raw.hex),
    offense: Uint8Array.from(raw.offense),
    band: Uint8Array.from(raw.band),
    day: Uint16Array.from(raw.day),
  };
  return { meta, hexes: hexFile.cells, inc };
}
