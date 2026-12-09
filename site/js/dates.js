// Day numbers count from 2022-01-01 (day 0). All arithmetic is in UTC so that
// daylight-saving changes cannot shift a date.
const EPOCH_MS = Date.UTC(2022, 0, 1);
const DAY_MS = 86400000;

export function dayToDate(day) {
  return new Date(EPOCH_MS + day * DAY_MS);
}

export function utcToDay(year, monthIndex, dayOfMonth) {
  return Math.round((Date.UTC(year, monthIndex, dayOfMonth) - EPOCH_MS) / DAY_MS);
}

export function yearStarts(lastDay) {
  const out = [];
  const lastYear = dayToDate(lastDay).getUTCFullYear();
  for (let year = 2022; year <= lastYear; year++) out.push({ year, startDay: utcToDay(year, 0, 1) });
  return out;
}

// months === null means "everything since 2022".
export function presetRange(lastDay, months) {
  if (months === null) return { dayFrom: 0, dayTo: lastDay };
  const d = dayToDate(lastDay);
  const from = utcToDay(d.getUTCFullYear(), d.getUTCMonth() - months, d.getUTCDate() + 1);
  return { dayFrom: Math.max(0, from), dayTo: lastDay };
}

export function monthIndexOfDay(day) {
  const d = dayToDate(day);
  return (d.getUTCFullYear() - 2022) * 12 + d.getUTCMonth();
}

export function monthStartDay(monthIndex) {
  return utcToDay(2022, monthIndex, 1);
}

export function monthEndDay(monthIndex) {
  return utcToDay(2022, monthIndex + 1, 0);
}

export function formatDay(day) {
  return dayToDate(day).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function formatMonth(monthIndex) {
  return new Date(Date.UTC(2022, monthIndex, 1)).toLocaleDateString('en-US', { year: 'numeric', month: 'short', timeZone: 'UTC' });
}
