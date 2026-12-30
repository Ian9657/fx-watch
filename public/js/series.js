// Pure helpers for a run of recorded quotes: rows of [t, ...one price per
// currency], oldest first, null where there was none. Shared by the page,
// the Worker and the tests. No DOM or I/O here.

// CITIC now and then quotes a price far off and takes it back with the next.
// A move of more than this share between two quotes is taken as real only
// once a second quote bears it out. A 10-minute move is normally under 0.1%.
export const JUMP = 0.01;
export const jumped = (a, b) => Math.abs(b / a - 1) > JUMP;

// The rows without lone wrong quotes: a price that jumps away from the one
// before it, when the next is back where that was, becomes null.
export function cleanSpikes(rows) {
  const out = rows.map(r => [...r]);
  for (let c = 1; c < (rows[0]?.length ?? 0); c++) {
    const at = out.filter(r => r[c] != null);
    for (let i = 1; i < at.length - 1; i++) {
      const prev = at[i - 1][c] ?? at[i - 2]?.[c], v = at[i][c], next = at[i + 1][c];
      if (prev != null && jumped(prev, v) && jumped(next, v) && !jumped(prev, next)) at[i][c] = null;
    }
  }
  return out;
}

// The rows holding column c's lowest and highest price (the first of each).
export function extremes(rows, c) {
  let low = null, high = null;
  for (const r of rows) {
    if (r[c] == null) continue;
    if (!low || r[c] < low[c]) low = r;
    if (!high || r[c] > high[c]) high = r;
  }
  return { low, high };
}

// At most about `max` rows for drawing column c: the lowest and highest of
// each stretch, so no low or high is lost, and the first and last row.
export function thin(rows, c, max) {
  if (rows.length <= max) return rows;
  const size = rows.length / Math.floor(max / 2), keep = new Set([rows[0], rows.at(-1)]);
  for (let from = 0; from < rows.length; from += size) {
    const { low, high } = extremes(rows.slice(Math.floor(from), Math.floor(from + size)), c);
    if (low) keep.add(low).add(high);
  }
  return rows.filter(r => keep.has(r));
}

// A finished day for the chart: the last row of each hour, and the rows
// with each currency's low and high of the day.
export function compactDay(rows) {
  const keep = new Set(rows.filter((r, i) => i === rows.length - 1 || Math.floor(rows[i + 1][0] / 3600) !== Math.floor(r[0] / 3600)));
  for (let c = 1; c < (rows[0]?.length ?? 0); c++) {
    const { low, high } = extremes(rows, c);
    if (low) keep.add(low).add(high);
  }
  return rows.filter(r => keep.has(r));
}

// Has CITIC stopped quoting? In its working day (weekdays 9:30 to 18:00 in
// Beijing) a quote STALL_HOURS old is no longer a price to act on. Outside
// those hours an old quote is expected.
export const STALL_HOURS = 3;
export function stalled(quoteMs, now = Date.now()) {
  const d = new Date(now + 8 * 3600_000), day = d.getUTCDay(), hour = d.getUTCHours() + d.getUTCMinutes() / 60;
  return quoteMs > 0 && day >= 1 && day <= 5 && hour >= 9.5 && hour < 18 && now - quoteMs > STALL_HOURS * 3600_000;
}
