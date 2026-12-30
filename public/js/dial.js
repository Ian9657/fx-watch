// The front of the watch: the dial, the digit window, the status line and
// the currency knob.
import { $, DEMO, store, state, time, per, limitsFor, span, position, pressable, feel, sound, haptic } from './shared.js';
import { spring, springSamples } from './spring.js';
import { stalled } from './series.js';
import { drawTape } from './tape.js';
import { drawChart, turned } from './back.js';

const QUOTE_STALE_MIN = 60;  // CITIC normally re-quotes every few minutes
const CHECK_STALE_MIN = 25;  // the alert check runs every 10 minutes
const minutesAgo = ms => (Date.now() - ms) / 60000;
const weekendInBeijing = () => [0, 6].includes(new Date(Date.now() + 8 * 3600_000).getUTCDay());
const dayAndTime = d => `${['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][d.getDay()]} ${time(d)}`;

// One line that says whether the prices and the alert check can be trusted.
export function renderStatus() {
  const { rates, feedError, lastGood, lastCheck, woundAt } = state;
  const quoteTime = Math.max(0, ...Object.values(rates).map(r => r.time * 1000));
  let level = 'ok';
  let text = woundAt && Date.now() - woundAt < 20_000 ? 'LIVE · REFRESHED JUST NOW' : 'LIVE';
  if (feedError) {
    level = 'error';
    text = lastGood ? `CITIC FEED ERROR · PRICES FROM ${time(new Date(lastGood))}` : 'CITIC FEED ERROR';
  } else if (quoteTime && minutesAgo(quoteTime) > QUOTE_STALE_MIN) {
    // CITIC barely re-quotes on its weekend (Saturday and Sunday in Beijing),
    // so an old quote then is expected, not a fault.
    if (weekendInBeijing()) {
      text = `WEEKEND · LAST QUOTE ${dayAndTime(new Date(quoteTime))}`;
    } else {
      level = 'warn';
      text = `NO NEW QUOTE SINCE ${time(new Date(quoteTime))}`;
    }
  }
  if (!lastCheck) {
    if (level === 'ok') level = 'warn';
    text += ' · ALERTS NOT CHECKED YET';
  } else if (minutesAgo(lastCheck) > CHECK_STALE_MIN) {
    if (level === 'ok') level = 'warn';
    text += ` · ALERTS LAST CHECKED ${time(new Date(lastCheck))}`;
  } else if (text === 'LIVE') {
    text += ` · ALERTS CHECKED ${time(new Date(lastCheck))}`;
  }
  // Alerts that can't fire matter more than anything above; with no
  // connection, the saved prices are all there is to go on.
  const { failing, alertError, offlineAt } = state;
  if (offlineAt) {
    level = 'warn';
    text = `OFFLINE · PRICES FROM ${time(new Date(offlineAt))}`;
  } else if (failing) {
    level = 'error';
    text = `ALERT CHECK FAILING · ${failing.count} IN A ROW`;
  } else if (alertError && minutesAgo(alertError.time) < 24 * 60) {
    level = 'error';
    text = `TELEGRAM FAILED AT ${time(new Date(alertError.time))}`;
  }
  if (DEMO) {
    level = 'ok';
    text = 'DEMO · SAMPLE DATA';
  }
  if (state.winding) text = 'WINDING…';
  $('refresh').className = `status ${level}${state.winding ? ' winding' : ''}`;
  $('status-text').textContent = text;
  $('refresh').title = failing?.error || alertError?.error || feedError || '';
}

const SVG = 'http://www.w3.org/2000/svg';
const point = (pos, r) => {
  const a = Math.PI * (1 - pos);
  return [170 + r * Math.cos(a), 170 - r * Math.sin(a)];
};
const arc = (a, b, r) => {
  const [x1, y1] = point(a, r);
  const [x2, y2] = point(b, r);
  return `M${x1.toFixed(2)},${y1.toFixed(2)} A${r},${r} 0 0 1 ${x2.toFixed(2)},${y2.toFixed(2)}`;
};
function svgEl(tag, attrs, text) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text) el.textContent = text;
  return el;
}

// The hand swings on a damped spring: past the price by about 7% of the way,
// back, and still. Browsers without linear() keep the curve in style.css.
const SWING_S = 1.3, SWING = [9, 0.65]; // seconds; stiffness and damping (spring.js)
function hangNeedle() {
  const end = spring(SWING_S, ...SWING);
  const way = springSamples(SWING_S, ...SWING, 30).map(x => (x / end).toFixed(4));
  $('needle').style.transitionTimingFunction = `linear(${way.join()})`;
}

// Parts of the face that never change: bands, 61 ticks, floor/ceiling markers.
export function buildFace() {
  hangNeedle();
  const bands = { buy: [0.003, 0.3], hold: [0.3, 0.7], high: [0.7, 0.997] };
  for (const [name, [a, b]] of Object.entries(bands)) {
    $(`band-${name}`).setAttribute('d', arc(a, b, 117));
    $(`path-${name}`).setAttribute('d', arc(a, b, 114.5));
  }
  $('ticks').replaceChildren(...Array.from({ length: 61 }, (_, i) => {
    // Three weights: the ticks with a price printed, those halfway, the rest.
    const [inner, width] = i % 10 === 0 ? [127.5, 2] : i % 5 === 0 ? [131, 1.2] : [134.5, 0.6];
    const [x1, y1] = point(i / 60, 140);
    const [x2, y2] = point(i / 60, inner);
    return svgEl('line', { x1, y1, x2, y2, 'stroke-width': width });
  }));
  $('markers').replaceChildren(...[0.3, 0.7].map(pos => {
    const pts = [point(pos, 128), point(pos - 0.013, 120), point(pos + 0.013, 120)];
    return svgEl('polygon', { points: pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ') });
  }));
}

// Printed prices around the scale, every other major tick.
// On a change of currency the numbers flip in left to right, like the
// digit window; otherwise they change in place.
let scaleFor = '';
function drawScale(price, { floor, ceiling }) {
  const [lo, hi] = span(price, floor, ceiling);
  const flip = scaleFor && scaleFor !== state.pair;
  scaleFor = state.pair;
  $('scale').replaceChildren(...Array.from({ length: 7 }, (_, k) => {
    const pos = k / 6;
    const [x, y] = point(pos, 98);
    const text = svgEl('text', { x: x.toFixed(1), y: (y + 3).toFixed(1) }, (lo + ((pos - 0.3) / 0.4) * (hi - lo)).toFixed(3));
    if (flip) {
      text.classList.add('flip-in');
      text.style.animationDelay = `${k * 45}ms`;
    }
    return text;
  }));
}

// A side that has alerted says, as its Telegram message does, the price of
// the next alert (the next step past the limit) and the price that resets
// it. Not while the sheet is open, since the draft limits are what's on show.
function alertNotes(p) {
  const sent = state.alerted?.[p], { floor, ceiling } = state.limits[p], k = state.rearm;
  if (!sent || state.draft) return [];
  const notes = [];
  const next = (side, limit) => {
    const n = state.steps?.[p]?.[side] || 1;
    return (side === 'floor' ? limit * (1 - n * state.step) : limit * (1 + n * state.step)).toFixed(4);
  };
  if (floor != null && (sent.floor === floor || sent.floor === true)) notes.push(`next alert below ${next('floor', floor)} · resets above ${(floor * (1 + k)).toFixed(4)}`);
  if (ceiling != null && (sent.ceiling === ceiling || sent.ceiling === true)) notes.push(`next alert above ${next('ceiling', ceiling)} · resets below ${(ceiling * (1 - k)).toFixed(4)}`);
  return notes;
}

function zoneOf(price, { floor, ceiling }) {
  if (floor != null && price < floor) return 'buy';
  if (ceiling != null && price > ceiling) return 'high';
  return floor == null && ceiling == null ? '' : 'hold';
}

function distance(price, { floor, ceiling }) {
  const d = n => Math.abs(n).toFixed(4);
  if (floor != null && price < floor) return `${d(floor - price)} below floor`;
  if (ceiling != null && price > ceiling) return `${d(price - ceiling)} above ceiling`;
  if (floor != null) return `${d(price - floor)} above floor`;
  if (ceiling != null) return `${d(ceiling - price)} below ceiling`;
  return 'No limits set';
}

// Split-flap digits. A changed digit flips like a real Solari board: the old
// top half falls away, then the new bottom half drops into place. Digits
// flip one after another, left to right.
let shown = ''; // digits currently on the flaps, so only changed ones flip
function drawFlaps(text) {
  const before = shown;
  const half = (side, ch, extra = '') => {
    const el = document.createElement('span');
    el.className = `half ${side} ${extra}`.trim();
    const inner = document.createElement('span');
    inner.className = 'ch';
    inner.textContent = ch;
    el.append(inner);
    return el;
  };
  let order = 0;
  $('flaps').replaceChildren(...[...text].map((ch, i) => {
    if (ch === '.') {
      const dot = document.createElement('span');
      dot.className = 'flap-dot';
      return dot;
    }
    const tile = document.createElement('span');
    tile.className = 'tile';
    const prev = before ? before[i] : ch;
    if (prev === ch) {
      tile.append(half('top', ch), half('bottom', ch));
    } else {
      const delay = order++ * 90;
      const fall = half('top', prev, 'fall');
      const rise = half('bottom', ch, 'rise');
      fall.style.animationDelay = `${delay}ms`;
      rise.style.animationDelay = `${delay + 200}ms`;
      tile.append(half('top', ch), half('bottom', prev), fall, rise);
    }
    return tile;
  }));
  $('flaps').setAttribute('aria-label', text);
  shown = text;
}

// On first showing, the hand starts at rest at the far left and sweeps up
// to the price, like an instrument waking; after that it simply follows.
// (Two frames' wait, so the page has drawn it at rest before it moves.)
let needleWoken = false, latest = 0;
function turnNeedle(deg) {
  const needle = $('needle');
  latest = deg;
  if (state.lidShut) return void (needle.style.transform = 'rotate(-90deg)'); // at rest until it's seen
  if (needleWoken) return void (needle.style.transform = `rotate(${deg}deg)`);
  needleWoken = true;
  needle.style.transform = 'rotate(-90deg)';
  requestAnimationFrame(() => requestAnimationFrame(() => {
    setTimeout(() => { needle.style.transform = `rotate(${latest}deg)`; }, 150);
  }));
}

// The lid has opened: wake the hand, without redrawing the page mid-swing.
export function wakeNeedle() {
  state.lidShut = false;
  turnNeedle(latest);
}

// Read out to screen readers when the price, currency or zone on the dial
// changes; not on opening, nor while the sheet previews a draft.
let said = '';
function announce(text) {
  if (state.draft || text === said) return;
  if (said) $('price-live').textContent = text;
  said = text;
}

export function render() {
  const { rates, feedError, pair } = state;
  // Old prices: the feed can't be reached, or CITIC has stopped quoting.
  const old = p => !!feedError || (!!rates[p] && stalled(rates[p].time * 1000));
  buildSelector();
  for (const p of knobList()) {
    // Every lamp shows its currency's zone, so the others are visible without switching.
    const zone = rates[p] && !old(p) ? zoneOf(rates[p].price, limitsFor(p)) : '';
    const pick = document.querySelector(`.pick[data-pair="${p}"]`);
    pick.querySelector('.lamp-dot').className = `lamp-dot ${zone}`;
    pick.setAttribute('aria-pressed', String(p === pair));
    pick.setAttribute('aria-label', `${p}${zone ? `, ${zone === 'high' ? 'too high' : zone}` : ''}`);
  }
  setMark();
  $('pair-label').textContent = `CNY PER ${per(pair)}`;

  const r = rates[pair];
  const l = limitsFor(pair);
  const noFloor = l.floor == null;
  const noCeiling = l.ceiling == null;
  const gauge = $('gauge');
  gauge.classList.toggle('no-floor', noFloor);
  gauge.classList.toggle('no-ceiling', noCeiling);
  gauge.classList.toggle('stale', old(pair));
  $('floor').textContent = noFloor ? 'Floor off' : `Floor ${l.floor.toFixed(4)}`;
  $('ceiling').textContent = noCeiling ? 'Ceiling off' : `Ceiling ${l.ceiling.toFixed(4)}`;
  $('label-floor').textContent = noFloor ? 'OFF' : 'BUY';
  $('label-ceiling').textContent = noCeiling ? 'OFF' : 'TOO HIGH';
  $('label-hold').textContent = noFloor && noCeiling ? 'ALERTS OFF' : 'HOLD';

  if (r) {
    const deg = position(r.price, l.floor, l.ceiling) * 180 - 90;
    turnNeedle(deg);
    drawScale(r.price, l);
    drawFlaps(r.price.toFixed(4));

    const zone = zoneOf(r.price, l);
    // An old price must not read as a current BUY/HOLD call.
    $('zone').textContent = old(pair) ? '· STALE ·'
      : { buy: '· BUY ·', high: '· TOO HIGH ·', hold: '· HOLD ·' }[zone] || '· ALERTS OFF ·';
    $('zone').className = `zone ${old(pair) ? '' : zone}`;

    const parts = [...alertNotes(pair), distance(r.price, l)];
    if (r.previousClose) {
      const pct = ((r.price - r.previousClose) / r.previousClose) * 100;
      parts.push(`${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(2)}% today`);
    }
    if (!DEMO) parts.push(`CITIC quoted ${time(new Date(r.time * 1000))}`);
    $('note').textContent = parts.join(' · ');
    const reading = `${r.price.toFixed(4)} CNY per ${per(pair)}, ${$('zone').textContent.replaceAll('·', '').trim()}`;
    $('gauge').setAttribute('aria-label', reading);
    announce(reading);
  }
  renderStatus();
  drawTape();
  if (turned()) drawChart(); // the back is redrawn when it's turned to
}

function selectPair(next) {
  if (next === state.pair) return;
  state.pair = next;
  store.set('pair', next);
  render();
}

// The knob is a selector with a stop for each of its currencies (one to
// four), a lamp for each beside it: the first half on the left, the rest on
// the right, the knob always in the middle. Tap it for the next stop, or
// turn it: its mark follows the finger across and the currency changes with
// a click at each stop; let go and it settles on the stop.
const STOPS = { 1: [-48], 2: [-48, 48], 3: [-66, -30, 48], 4: [-66, -30, 30, 66] };
const knob = $('knob'), mark = knob.querySelector('.knob-mark');
const knobList = () => state.knobDraft ?? state.knob;
const stops = () => STOPS[knobList().length];
let built = '';
function buildSelector() {
  const list = knobList();
  if (list.join() === built) return;
  built = list.join();
  const pick = p => {
    const b = Object.assign(document.createElement('button'), { className: 'pick' });
    b.dataset.pair = p;
    b.innerHTML = `<span class="lamp-dot"></span><span class="caps">${p}</span>`;
    pressable(b);
    feel(b);
    b.addEventListener('click', () => selectPair(p));
    return b;
  };
  const left = Math.ceil(list.length / 2);
  $('picks-left').replaceChildren(...list.slice(0, left).map(pick));
  $('picks-right').replaceChildren(...list.slice(left).map(pick));
}
// Off the knob (a currency opened in the sheet), the mark rests at the top.
function setMark() {
  const i = knobList().indexOf(state.pair);
  knob.style.setProperty('--stop', `${i < 0 ? 0 : stops()[i]}deg`);
}

function detent(next) {
  if (next === state.pair) return;
  haptic(6);
  sound('clack');
  selectPair(next);
}
pressable(knob);
feel(knob);
let turn = null, turnedByDrag = false;
knob.addEventListener('pointerdown', e => {
  knob.setPointerCapture(e.pointerId);
  const i = knobList().indexOf(state.pair);
  turn = { x: e.clientX, from: i < 0 ? 0 : stops()[i], moved: false };
});
knob.addEventListener('pointermove', e => {
  if (!turn) return;
  const dx = e.clientX - turn.x;
  if (!turn.moved && Math.abs(dx) < 6) return;
  turn.moved = true;
  const at = stops();
  const deg = Math.max(at[0] - 6, Math.min(at.at(-1) + 6, turn.from + dx * 1.6));
  mark.classList.add('following');
  mark.style.transform = `rotate(${deg}deg)`;
  // The nearest stop: the click comes as the mark passes halfway between two.
  const near = at.reduce((best, a, i) => Math.abs(a - deg) < Math.abs(at[best] - deg) ? i : best, 0);
  detent(knobList()[near]);
});
const letGo = () => {
  if (!turn) return;
  turnedByDrag = turn.moved;
  turn = null;
  mark.classList.remove('following');
  mark.style.transform = ''; // back to its stop, set by --stop
};
knob.addEventListener('pointerup', letGo);
knob.addEventListener('pointercancel', letGo);
knob.addEventListener('click', () => {
  if (turnedByDrag) return void (turnedByDrag = false);
  const list = knobList();
  detent(list[(list.indexOf(state.pair) + 1) % list.length]);
});
