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

// Share of the non-zero scores at or below each class break. The steps narrow
// towards the top so that the dark shades stay rare: classes 1 to 6 hold about
// 35, 25, 20, 13, 5 and 2 percent of the locations that have a score. The map
// leaves class 1 unshaded, so only the busier two thirds carry a colour.
export const CLASS_PERCENTILES = [35, 60, 80, 93, 98];

// Five upper bounds, one per entry of CLASS_PERCENTILES. A score belongs to
// class 1 + (number of breaks below it). Two rules keep sparse selections honest:
// - breaks 2 to 5 are never below 1, 2, 3 and 4, so a single incident nearby
//   stays in a pale class instead of reaching the darkest;
// - the first break hides a whole incident (a score of 1 or more) only when
//   the selection is busy enough for it to exceed 1. Otherwise it is 0.5, and
//   the unshaded class holds only hexagons whose sole incident was next door.
export function classBreaks(scores) {
  const v = Array.from(scores).filter(s => s > 0).sort((a, b) => a - b);
  if (v.length === 0) return CLASS_PERCENTILES.map(() => Infinity);
  const raw = CLASS_PERCENTILES.map(p => v[Math.max(0, Math.ceil((v.length * p) / 100) - 1)]);
  return raw.map((q, k) => (k === 0 ? (q > 1 ? q : 0.5) : Math.max(q, k)));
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
