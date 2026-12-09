// Pure counting logic. No DOM, no network: everything here is unit-tested.
export const NEIGHBOR_WEIGHT = 0.5;

export function ownCounts(inc, nHex, f, { allBands = false } = {}) {
  const out = new Int32Array(nHex);
  for (let i = 0; i < inc.hex.length; i++) {
    if (!f.offenses[inc.offense[i]]) continue;
    if (!allBands && !f.bands[inc.band[i]]) continue;
    if (inc.day[i] < f.dayFrom || inc.day[i] > f.dayTo) continue;
    out[inc.hex[i]]++;
  }
  return out;
}

export function areaCounts(own, hexes) {
  const out = new Int32Array(own.length);
  for (let i = 0; i < own.length; i++) {
    let sum = own[i];
    for (const j of hexes[i].n) sum += own[j];
    out[i] = sum;
  }
  return out;
}

export function weightedScores(own, hexes, w = NEIGHBOR_WEIGHT) {
  const out = new Float64Array(own.length);
  for (let i = 0; i < own.length; i++) {
    let around = 0;
    for (const j of hexes[i].n) around += own[j];
    out[i] = own[i] + w * around;
  }
  return out;
}

// Four upper bounds that split the non-zero scores into five groups of
// roughly equal size. A score belongs to class 1 + (number of breaks below it).
// The k-th break is never below k, so that with a sparse selection a single
// incident nearby stays in a pale class instead of reaching the darkest.
export function classBreaks(scores) {
  const v = Array.from(scores).filter(s => s > 0).sort((a, b) => a - b);
  if (v.length === 0) return [Infinity, Infinity, Infinity, Infinity];
  return [1, 2, 3, 4].map(k => Math.max(v[Math.max(0, Math.ceil((v.length * k) / 5) - 1)], k));
}

export function classOf(score, breaks) {
  if (score <= 0) return 0;
  let cls = 1;
  for (const b of breaks) if (score > b) cls++;
  return cls;
}

export function percentileOf(scores, i) {
  let lower = 0;
  for (let k = 0; k < scores.length; k++) if (scores[k] < scores[i]) lower++;
  return Math.floor((lower * 100) / scores.length);
}

// A percentile means little when most cells score zero: one incident nearby
// would already beat them all. Rank only when at most half the cells are zero.
export function canRank(scores) {
  let zero = 0;
  for (const s of scores) if (s <= 0) zero++;
  return scores.length > 0 && zero / scores.length <= 0.5;
}

// cells: null for the whole city, or a Set of hexagon indices.
// byBand ignores the band filter; byYear ignores the period filter.
export function summarize(inc, f, cells, starts) {
  const byOffense = new Array(f.offenses.length).fill(0);
  const byBand = new Array(f.bands.length).fill(0);
  const byYear = starts.map(s => ({ year: s.year, count: 0 }));
  let total = 0;
  for (let i = 0; i < inc.hex.length; i++) {
    if (cells && !cells.has(inc.hex[i])) continue;
    if (!f.offenses[inc.offense[i]]) continue;
    const inBand = f.bands[inc.band[i]];
    const inPeriod = inc.day[i] >= f.dayFrom && inc.day[i] <= f.dayTo;
    if (inPeriod) byBand[inc.band[i]]++;
    if (inBand) {
      let y = starts.length - 1;
      while (y > 0 && inc.day[i] < starts[y].startDay) y--;
      byYear[y].count++;
    }
    if (inBand && inPeriod) {
      total++;
      byOffense[inc.offense[i]]++;
    }
  }
  return { total, byOffense, byBand, byYear };
}

export function nearestHex(hexes, lat, lng) {
  const RAD = Math.PI / 180;
  const EARTH = 6371000;
  const cos = Math.cos(lat * RAD);
  let index = -1;
  let best = Infinity;
  for (let i = 0; i < hexes.length; i++) {
    const dy = (hexes[i].c[0] - lat) * RAD * EARTH;
    const dx = (hexes[i].c[1] - lng) * RAD * EARTH * cos;
    const d = dx * dx + dy * dy;
    if (d < best) { best = d; index = i; }
  }
  return { index, meters: Math.sqrt(best) };
}
