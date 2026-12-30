// Pure helpers shared by the worker and tests. No I/O here.
import { jumped } from '../public/js/series.js';

// The currencies the app watches: limits, alerts, the page. JPY is quoted
// per 100 units, as CITIC does, so it keeps four places on the drums like
// the rest; the others per unit.
export const PAIRS = ['USD', 'GBP', 'EUR', 'JPY', 'HKD', 'AUD', 'CAD', 'SGD'];
export const unit = p => p === 'JPY' ? 100 : 1;

// CITIC Bank's code for every currency in its rate feed, in the order
// history records them. The eight in PAIRS are the ones shown and alerted on.
export const CURRENCIES = {
  USD: '014001', GBP: '012001', EUR: '051001', JPY: '027001', HKD: '013001',
  CAD: '028001', CHF: '015001', NZD: '062001', AUD: '029001', SGD: '018001',
  DKK: '022001', SEK: '021001', NOK: '023001', KRW: '085001', THB: '038001',
  MOP: '081001', KZT: '031001', SAR: '065001', ZAR: '096001', IDR: '041001',
};
export const CODES = Object.keys(CURRENCIES);

// CITIC quotes are Beijing time (UTC+8).
const BEIJING = 8 * 3600 * 1000;

// CITIC rate feed (JSONP) → { GBP: { price, sell, buy, time }, ... } for
// every currency in it. sell is the customer buy price (客户购汇价) and buy
// the customer sell price (客户结汇价), both as quoted: CNY per 100 units.
// price is sell in the currency's own unit (see unit). A currency missing
// from the feed is left out; a feed with none of PAIRS is an error.
export function parseCitic(text) {
  const json = JSON.parse(text.slice(text.indexOf('(') + 1, text.lastIndexOf(')')));
  const rows = json?.content?.resultList;
  if (!Array.isArray(rows)) throw new Error('Unexpected CITIC response');
  const quotes = {};
  for (const code of CODES) {
    const row = rows.find(r => r.curCode === CURRENCIES[code]);
    const sell = Number(row?.cstexcSellPrice), buy = Number(row?.cstexcBuyPrice);
    if (!Number.isFinite(sell) || sell <= 0) continue;
    const [y, m, d] = row.quotePriceDate.match(/\d+/g).map(Number);
    const [hh, mm, ss] = row.quotePriceTime.split(':').map(Number);
    const time = (Date.UTC(y, m - 1, d, hh, mm, ss) - BEIJING) / 1000;
    quotes[code] = { price: price(code, sell), sell, buy: Number.isFinite(buy) && buy > 0 ? buy : null, time };
  }
  if (!PAIRS.some(p => quotes[p])) throw new Error('No CITIC price for any currency watched');
  return quotes;
}

// A price as quoted (CNY per 100) in the currency's own unit. Dividing
// leaves float noise (893.41 / 100 = 8.934099999999999), so round to the 4
// places shown.
export const price = (code, quoted) => +(quoted * unit(code) / 100).toFixed(4);

// Price history is kept one record per Beijing day,
//   { codes: [...CODES], rows: [[t, ...sell per code, ...buy per code]] },
// oldest first, one row per new quote the 10-minute check sees, prices as
// quoted (per 100 units) and null where CITIC had none. A day holds at most
// 144 rows (about 50 KB). Each record expires on its own after HISTORY_DAYS
// (+2 for days that straddle the cut-off).
//
// Reading 90 full days would cost more CPU than a free Worker request has,
// so days older than the last week are also kept together, thinned, in one
// record (chart): the last row of each hour and each currency's low and high
// of the day (series.js). The chart uses that and the last week's full days.
// The check fills it, at most CHART_BATCH days at a time to stay within its
// CPU; a day not in it yet is read on its own. (r: records are hourly
// rollups from before it, no longer written; they expire on their own.)
export const HISTORY_DAYS = 90;
export const FULL_DAYS = 8;
export const CHART_BATCH = 6;
export const DAY_TTL = (HISTORY_DAYS + 2) * 86400; // seconds
export const dayKey = day => `h:${day}`;
export const rollupKey = day => `r:${day}`;

export const toRow = (t, quotes) => [t, ...CODES.map(c => quotes[c]?.sell ?? null), ...CODES.map(c => quotes[c]?.buy ?? null)];

// A stored day record in today's layout. Records from before every
// currency was kept are [t, GBP, USD] rows of per-unit sell prices; a
// record kept under another list of codes is laid out again.
export function normalizeDay(value) {
  if (!value) return { codes: CODES, rows: [] };
  const old = Array.isArray(value)
    ? { codes: ['GBP', 'USD'], rows: value.map(([t, ...prices]) => [t, ...prices.map(v => v == null ? null : +(v * 100).toFixed(4)), ...prices.map(() => null)]) }
    : value;
  if (old.codes.join() === CODES.join()) return old;
  const n = old.codes.length, at = CODES.map(c => old.codes.indexOf(c));
  return { codes: CODES, rows: old.rows.map(r => [r[0], ...at.map(i => i < 0 ? null : r[1 + i]), ...at.map(i => i < 0 ? null : r[1 + n + i])]) };
}

// Rows of [t, ...sell prices of `pairs` in their own units]: the shape the
// page, the tape and yesterday's close use.
export function pairRows(record, pairs = PAIRS) {
  const at = pairs.map(p => 1 + record.codes.indexOf(p));
  return record.rows.map(r => [r[0], ...at.map((i, k) => i < 1 || r[i] == null ? null : price(pairs[k], r[i]))]);
}

// The last row of each hour.
export const hourly = rows => rows.filter((r, i) => i === rows.length - 1 || Math.floor(rows[i + 1][0] / 3600) !== Math.floor(r[0] / 3600));

// Add a row to a day's rows unless it repeats the last quote.
export function appendRow(rows, row) {
  return rows.at(-1)?.[0] === row[0] ? rows : [...rows, row];
}

// Group rows by Beijing day, for moving an older single history record over.
export function splitByDay(rows) {
  const days = {};
  for (const row of rows) (days[beijingDay(row[0] * 1000)] ??= []).push(row);
  return days;
}

// The ticker tape: the last TAPE_LENGTH quotes, newest first.
export const TAPE_LENGTH = 12;
export function tapeFrom(rows) {
  return rows.slice(-TAPE_LENGTH).reverse().map(([t, ...prices]) => ({ t, ...Object.fromEntries(PAIRS.map((p, i) => [p, prices[i]])) }));
}

// The Beijing days from `from` back `n` days (YYYY-MM-DD, newest first).
export function daysBack(from, n) {
  const start = Date.parse(`${from}T00:00:00Z`);
  return Array.from({ length: n }, (_, i) => new Date(start - i * 86400_000).toISOString().slice(0, 10));
}

// Beijing calendar date (YYYY-MM-DD) for an epoch-ms timestamp.
export function beijingDay(ms) {
  return new Date(ms + BEIJING).toISOString().slice(0, 10);
}

export const SIDES = ['floor', 'ceiling'];

// The currencies on the dial's knob, in the order its stops turn through:
// one to four of PAIRS, chosen in the settings sheet.
export const KNOB = ['GBP', 'USD'];
export const KNOB_MAX = 4;
export function validKnob(list) {
  return Array.isArray(list) && list.length >= 1 && list.length <= KNOB_MAX
    && new Set(list).size === list.length && list.every(p => PAIRS.includes(p));
}

export function validLimit(value) {
  return value === null || (Number.isFinite(value) && value > 0 && value < 1000);
}

// Settings saved before ceilings existed: { floors: { GBP: n } } and
// alerted: { GBP: bool } → { limits: { GBP: { floor, ceiling } } } and
// alerted: { GBP: { floor, ceiling } }.
// Limits for every currency watched, none set for those added since.
export const fillLimits = (limits = {}) => Object.fromEntries(PAIRS.map(p => [p, { floor: null, ceiling: null, ...limits[p] }]));

export function migrate(data) {
  const limits = fillLimits(data.limits || Object.fromEntries(Object.entries(data.floors || {}).map(([p, floor]) => [p, { floor, ceiling: null }])));
  const alerted = Object.fromEntries(PAIRS.map(p => {
    const a = data.alerted?.[p];
    // A side holds the limit it alerted for (a number), true from older
    // records, or false.
    const keep = v => typeof v === 'number' ? v : !!v;
    return [p, typeof a === 'object' && a ? { floor: keep(a.floor), ceiling: keep(a.ceiling) } : { floor: !!a, ceiling: false }];
  }));
  const { floors, ...rest } = data;
  return { ...rest, limits, alerted };
}

const crossed = (side, rate, limit) => side === 'floor' ? rate < limit : rate > limit;

// A side re-arms only once the rate is back inside its limit by this
// fraction, so a price wobbling around the floor doesn't alert again and
// again. 0.1% is about 0.009 on GBP/CNY, roughly a quarter of a quiet day.
export const REARM = 0.001;

// The rate a side must get back past to re-arm.
export const rearmAt = (side, limit) => side === 'floor' ? limit * (1 + REARM) : limit * (1 - REARM);
const rearmed = (side, rate, limit) =>
  side === 'floor' ? rate > rearmAt(side, limit) : rate < rearmAt(side, limit);

// Past a limit, the alert steps further every STEP of it: steps at the
// limit, then 0.2%, 0.4%, ... beyond (for a floor of 8.94: 8.9400, 8.9221,
// 8.9042, ...). Fixed prices, known ahead, so a price wobbling about one of
// them alerts at it once, like the limit itself.
export const STEP = 0.002;

// The price of a side's nth step (1 is the limit itself).
export const stepAt = (side, limit, n) => side === 'floor' ? limit * (1 - (n - 1) * STEP) : limit * (1 + (n - 1) * STEP);

// The deepest step the rate is past (0 when it isn't past the limit).
export function stepOf(side, rate, limit) {
  if (!crossed(side, rate, limit)) return 0;
  // Worked out, then nudged past float rounding at a step's exact price.
  let n = 1 + Math.floor(Math.abs(rate - limit) / (limit * STEP));
  while (n > 1 && !crossed(side, rate, stepAt(side, limit, n))) n--;
  while (crossed(side, rate, stepAt(side, limit, n + 1))) n++;
  return n;
}

// Which of a check's prices to act on. One that has jumped (series.js) from
// the last price acted on is held back until the next check bears it out, so
// a single wrong quote sends nothing; a real jump alerts one check later.
// `known` is the last price acted on for each currency, `held` those waiting.
export function trust(rates, last, held) {
  const good = {}, known = {}, waiting = {};
  for (const [pair, rate] of Object.entries(rates)) {
    const prev = last?.[pair], before = held?.[pair];
    if (prev && jumped(prev, rate) && !(before && !jumped(before, rate))) {
      waiting[pair] = rate;
      known[pair] = prev;
    } else good[pair] = known[pair] = rate;
  }
  return { rates: good, known, held: waiting };
}

// Decide which alerts to send. Each side alerts when the rate crosses its
// limit (below a floor, above a ceiling) and again, straight away, each
// time it gets past a deeper step; a jump past several steps at once sends
// one alert, for the deepest. While the rate stays out there it repeats
// every REPEAT_MS from the last alert, if the price has changed since that
// alert (CITIC barely re-quotes at weekends, and the same price again tells
// nothing new). It goes quiet once the rate is back
// inside the limit by more than REARM; coming back sends nothing, and the
// steps already passed stay sent until then.
//
// A side that has alerted records the limit it alerted for, so a new limit
// can alert straight away without anyone resetting it: saving settings
// never has to touch the alert state, and the check never has to touch the
// limits. (`true` is the old record, from before limits were kept.)
// `sentAt` holds when each side last alerted and `sentRate` at what price,
// for the repeats, and `steps` the deepest step it has alerted at (missing,
// from before steps: 1).
export const REPEAT_MS = 4 * 3600_000;

export function evaluate(rates, limits, alerted, sentAt = {}, now = Date.now(), steps = {}, sentRate = {}) {
  const next = {}, nextAt = {}, nextSteps = {}, nextRate = {};
  const alerts = [];
  for (const pair of PAIRS) {
    next[pair] = { floor: false, ceiling: false, ...alerted[pair] };
    nextAt[pair] = { floor: null, ceiling: null, ...sentAt[pair] };
    nextSteps[pair] = Object.fromEntries(SIDES.map(side => [side, steps[pair]?.[side] ?? (next[pair][side] === false ? 0 : 1)]));
    nextRate[pair] = { floor: null, ceiling: null, ...sentRate[pair] };
    const rate = rates[pair];
    // No quote this time (missing from the feed): keep the state as it was.
    if (!Number.isFinite(rate)) continue;
    for (const side of SIDES) {
      const limit = limits[pair]?.[side];
      const sent = alerted[pair]?.[side];
      const at = sentAt[pair]?.[side] ?? null;
      if (limit == null || (!crossed(side, rate, limit) && rearmed(side, rate, limit))) {
        next[pair][side] = false;
        nextAt[pair][side] = null;
        nextSteps[pair][side] = 0;
        nextRate[pair][side] = null;
      } else if (crossed(side, rate, limit)) {
        const step = stepOf(side, rate, limit);
        if (sent !== limit && sent !== true) {
          alerts.push({ pair, side, rate, limit, step, repeat: false, further: false });
          nextAt[pair][side] = now;
          nextSteps[pair][side] = step;
          nextRate[pair][side] = rate;
        } else if (step > nextSteps[pair][side]) {
          alerts.push({ pair, side, rate, limit, step, repeat: false, further: true });
          nextAt[pair][side] = now;
          nextSteps[pair][side] = step;
          nextRate[pair][side] = rate;
        } else if (at == null) {
          nextAt[pair][side] = now; // an old record with no time: start the clock
        } else if (now - at >= REPEAT_MS && rate !== sentRate[pair]?.[side]) {
          alerts.push({ pair, side, rate, limit, step: nextSteps[pair][side], repeat: true, further: false });
          nextAt[pair][side] = now;
          nextRate[pair][side] = rate;
        }
        next[pair][side] = limit;
      }
    }
  }
  return { alerts, alerted: next, sentAt: nextAt, steps: nextSteps, sentRate: nextRate };
}

// Three lines, the same for every alert: the price and what happened (all
// a phone's notification shows), the next alert's price and the one that
// resets the side (as the dial says), and the site.
const label = pair => unit(pair) === 1 ? pair : `${unit(pair)} ${pair}`;
export function alertMessage({ pair, side, rate, limit, step = 1, repeat }, site) {
  const where = side === 'floor' ? 'below' : 'above', back = side === 'floor' ? 'above' : 'below';
  const sign = side === 'floor' ? '−' : '+';
  const what = repeat ? `still ${where} ${side} ${limit.toFixed(4)}`
    : step > 1 ? `past ${stepAt(side, limit, step).toFixed(4)} (${side} ${sign}${((step - 1) * STEP * 100).toFixed(1)}%)`
    : `${where} ${side} ${limit.toFixed(4)}`;
  return `${label(pair)} ${rate.toFixed(4)} · ${what}\n` +
    `Next alert ${where} ${stepAt(side, limit, step + 1).toFixed(4)} · resets ${back} ${rearmAt(side, limit).toFixed(4)}` +
    (site ? `\n${site}` : '');
}

function describeLimits({ floor, ceiling } = {}) {
  const parts = [];
  if (floor != null) parts.push(`below ${floor.toFixed(4)}`);
  if (ceiling != null) parts.push(`above ${ceiling.toFixed(4)}`);
  return parts.length ? parts.join(' or ') : 'off';
}

// Confirms delivery only; says nothing about whether a limit was crossed.
export function testMessage(quotes, limits) {
  const lines = PAIRS.filter(p => quotes[p]).map(p => `${label(p)} ${quotes[p].price.toFixed(4)} · ${describeLimits(limits[p])}`);
  return `Test · notifications are working\n${lines.join('\n')}`;
}

// Quiet hours: from QUIET_FROM to QUIET_TO o'clock on the owner's clock
// (the time zone their page reports), the check's messages arrive silently,
// with no sound or buzz. Nothing is held back. With no time zone known yet,
// nothing is silent.
export const QUIET_FROM = 23, QUIET_TO = 7;
export function validZone(tz) {
  try { return typeof tz === 'string' && tz.length < 64 && !!new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { return false; }
}
export function quietAt(ms, tz) {
  if (!validZone(tz)) return false;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(ms));
  return hour >= QUIET_FROM || hour < QUIET_TO;
}

// When the 10-minute check keeps failing, alerts can't fire, so say so once
// it has failed FAIL_ALERT_AFTER times in a row (about half an hour), and
// again when it recovers.
export const FAIL_ALERT_AFTER = 3;

export function failingMessage({ count, error }, site) {
  return `Price check failing · ${count} in a row (about ${count * 10} min)\n` +
    `Alerts paused · last error: ${error}` +
    (site ? `\n${site}` : '');
}

export function recoveredMessage({ count }) {
  return `Price check working again · after ${count} failures (about ${count * 10} min)\nAlerts back on`;
}
