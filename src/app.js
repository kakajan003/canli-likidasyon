import { createChart, CandlestickSeries, HistogramSeries, createSeriesMarkers } from 'lightweight-charts';
import { COINS, WINDOWS, ZONES, SEC, MIN, HOUR, DAY, minuteOf, windowStart, fmtTime, zoneName, totals, windowState } from './shared.js';
import { T } from './i18n.js';
import { Live, Rest } from './net.js';
import { Store } from './store.js';
import { Engine } from './engine.js';
import { LiqMap } from './map.js';
import { WALLETS } from './seed.js';

const $ = (id) => document.getElementById(id), root = document.documentElement;
const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
const set = (n, x) => { x = String(x); if (n.textContent !== x) n.textContent = x; }, cls = (n, c) => { if (n.className !== c) n.className = c; };
const read = (k, d) => { try { return JSON.parse(localStorage.getItem('liq.' + k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem('liq.' + k, JSON.stringify(v)); return true; } catch { return false; } };
const oneOf = (v, list, d) => (list.includes(v) ? v : d);

const S = {
  lang: oneOf(read('lang'), ['tr', 'en'], navigator.language?.startsWith('en') ? 'en' : 'tr'), zone: oneOf(read('zone'), ZONES, ZONES[0]), w: oneOf(read('w'), WINDOWS, MIN),
  asset: oneOf(read('asset'), COINS, ''), chart: oneOf(read('chart'), COINS, COINS[0]), min: Math.max(0, +read('min', 0) || 0), snd: read('snd', false) === true, sndMin: Math.max(0, +read('sndMin', 10000) || 0),
  range: oneOf(read('range'), [2, 5, 10, 30], 10), view: oneOf(read('view'), ['auto', 'phone', 'wide'], 'auto'), tab: oneOf(read('tab'), ['sum', 'chart', 'feed', 'map', 'set'], 'sum'), wake: read('wake', false) === true,
};
const store = new Store(); try { const d = read('data'); if (d) store.load(d, Date.now()); } catch { /* unreadable old data: start fresh */ }
const live = new Live(), rest = new Rest(live, read('rest')), engine = new Engine({ store, live, rest, cost: read('cost', {}) }), map = new LiqMap(engine, WALLETS, read('pos', []));

const t = () => T[S.lang], now = () => engine.now(), off = () => S.zone * MIN, loc = () => (S.lang === 'tr' ? 'tr-TR' : 'en-US'), time = (x) => fmtTime(x, off());
const dayNo = (x) => Math.floor((x + off()) / DAY), day = (x, month = 'long') => new Date(x + off()).toLocaleDateString(loc(), { day: 'numeric', month, timeZone: 'UTC' });
const usd = (u6) => { const v = u6 / 1e6, a = Math.abs(v), s = v < 0 ? '−' : ''; return s + '$' + (a >= 1e6 ? (a / 1e6).toLocaleString(loc(), { maximumFractionDigits: 2, minimumFractionDigits: 2 }) + 'M' : a.toLocaleString(loc(), { maximumFractionDigits: a < 100 ? 2 : 0 })); };
const price = (p) => (p == null ? '–' : ((d) => p.toLocaleString(loc(), { maximumFractionDigits: d, minimumFractionDigits: d }))(p < 10 ? 5 : p < 200 ? 3 : 2));
const wName = (w) => { const s = w / 1000, u = t().u; return s < 60 ? s + ' ' + u.s : s < 3600 ? s / 60 + ' ' + u.m : s / 3600 + ' ' + u.h; };
const pad = (x) => String(x).padStart(2, '0'), cd = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return s < 60 ? String(s) : s < 3600 ? `${(s / 60) | 0}:${pad(s % 60)}` : `${(s / 3600) | 0}:${pad(((s % 3600) / 60) | 0)}:${pad(s % 60)}`; };
const sideTxt = (s) => (s === 'L' ? '▼ ' : '▲ ') + t()[s];

// Everything known about one window: totals plus what is still missing or unverified
function win(coin, from, w) {
  const r = { ...totals(store.events.values(), { coin, from, to: from + w, min: S.min, since: engine.startedAt }), ...engine.cover(coin, from, from + w) };
  r.state = windowState({ connected: engine.connected(coin), ...r }); return r;
}
const say = (r) => t()[r.state === 'none' && S.min ? 'noneMin' : r.state].replace('{n}', r.pending).replace('{x}', usd(S.min * 1e6)); // only for windows without a liquidation
const notes = (r) => [r.state === 'gap' ? '' : r.missing ? t().gapN.replace('{n}', r.missing) : r.unknown ? t().gapU : '', r.pending && r.state !== 'verifying' ? t().pendN.replace('{n}', r.pending) : ''].filter(Boolean).join(' · ');

// ---- layout: phone or tablet/computer, automatic unless chosen by hand
const VP = document.querySelector('meta[name=viewport]'), VP0 = VP.content; let mode = '';
function layout() {
  const m = S.view !== 'auto' ? S.view : innerWidth >= 700 && innerHeight >= 500 && !VP.content.startsWith('width=1100') ? 'wide' : 'phone';
  if (S.view === 'wide' && innerWidth < 900 && VP.content === VP0) VP.content = 'width=1100,viewport-fit=cover'; // computer view on a phone: zoomed out, pinch to zoom in
  cls(root, `${m} t-${S.tab}`); if (m !== mode) { mode = m; build(); }
}
function setView(v) { S.view = v; write('view', v); if (v !== 'wide' && VP.content !== VP0) { VP.content = VP0; setTimeout(layout, 300); } layout(); build(); }
function setTab(x) { S.tab = x; write('tab', x); layout(); scrollTo(0, 0); build(); }
addEventListener('resize', layout);

const ICONS = { sum: 'M4 5h16v5H4zM4 14h16v5H4z', chart: 'M7 4v16M7 8h0M5 8h4v7H5zM17 3v18M15 6h4v9h-4z', feed: 'M4 6h16M4 12h16M4 18h10', map: 'M4 5h9M4 10h15M4 15h6M4 20h12', set: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4' };
const cards = {}; let feedKey = '', markKey = '', mapKey = '';
function build() {
  const T0 = t(); root.lang = S.lang; document.title = T0.title; feedKey = markKey = mapKey = '';
  document.querySelectorAll('[data-t]').forEach((e) => set(e, T0[e.dataset.t])); document.querySelectorAll('[data-l]').forEach((e) => e.setAttribute('aria-label', T0[e.dataset.l]));
  const pick = (id, items, cur, fn) => $(id).replaceChildren(...items.map(([v, x]) => { const b = el('button', '', x); b.type = 'button'; b.dataset.v = v; b.setAttribute('aria-pressed', v === cur); b.onclick = () => fn(v); return b; }));
  const put = (k, v) => { S[k] = v; write(k, v); };
  pick('wins', WINDOWS.map((w) => [w, wName(w)]), S.w, (w) => { put('w', w); build(); loadChart(); });
  pick('assets', [['', T0.all], ...COINS.map((c) => [c, T0.names[c]])], S.asset, (c) => { put('asset', c); if (c) choose(c); build(); });
  pick('ranges', [2, 5, 10, 30].map((r) => [r, '±' + r + '%']), S.range, (r) => { put('range', r); build(); });
  pick('views', ['auto', 'phone', 'wide'].map((v) => [v, T0.views[v]]), S.view, setView);
  pick('langs', [['tr', 'Türkçe'], ['en', 'English']], S.lang, (l) => { put('lang', l); build(); });
  $('tabs').replaceChildren(...['sum', 'chart', 'feed', 'map', 'set'].map((x) => { const b = el('button'); b.type = 'button'; b.dataset.v = x; b.setAttribute('aria-pressed', x === S.tab); b.onclick = () => setTab(x); const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', ICONS[x]); s.append(p); b.append(s, el('span', '', T0.tabs[x])); return b; }));
  for (const [id, long] of [['zoneTop', false], ['zone', true]]) { $(id).replaceChildren(...ZONES.map((z) => { const o = el('option', '', zoneName(z) + (long ? ' · ' + T0.zones[z] : '')); o.value = z; return o; })); $(id).value = S.zone; }
  const other = mode === 'wide' ? 'phone' : 'wide'; set($('viewTop'), `${T0.view}: ${T0.views[mode || 'phone']}`); $('viewTop').onclick = () => setView(other);
  $('min').value = S.min; $('sndMin').value = S.sndMin; $('snd').checked = S.snd; $('wake').checked = S.wake; $('wake').disabled = !('wakeLock' in navigator);
  set($('foot'), T0.foot.replace('{z}', zoneName(S.zone))); set($('chartName'), `${T0.names[S.chart]} · ${wName(S.w)}`); set($('mapName'), T0.names[S.chart]); $('secNote').hidden = S.w >= MIN;
  $('cards').replaceChildren(...COINS.filter((c) => !S.asset || c === S.asset).map(card)); render();
}
function choose(c) { if (c === S.chart) return; S.chart = c; write('chart', c); build(); loadChart(); }
function card(c) {
  const T0 = t(), e = el('article', 'card'), n = { e, p: el('span', 'num', '–'), st: el('div', 'st'), bar: el('div', 'bar'), prev: el('div', 'num'), last: el('div', 'num') }, h = el('div', 't'), dl = el('dl'), x = el('div', 'x');
  e.tabIndex = 0; e.dataset.c = c; const go = () => { choose(c); if (mode === 'phone') setTab('chart'); }; e.onclick = go; e.onkeydown = (k) => { if (k.key === 'Enter') go(); };
  h.append(el('span', '', T0.names[c]), n.p); n.bar.append(el('i'), el('i'));
  for (const [k, l, s] of [['L', 'longs', 'L'], ['S', 'shorts', 'S'], ['D', 'diff', ''], ['N', 'events', '']]) { const d = el('div'); d.style.display = 'contents'; d.append(el('dt', '', T0[l]), (n[k] = el('dd', 'num ' + s, '–'))); dl.append(d); }
  x.append(n.prev, n.last); e.append(h, n.st, n.bar, dl, x); cards[c] = n; return e;
}
const shows = (x) => mode === 'wide' || S.tab === x;

function render() {
  const n = now(), T0 = t(), st = engine.status();
  set($('clock'), time(n)); status(st); hero(n);
  const wa = windowStart(n, S.w, off()), info = [S.w === MIN ? '' : `${wName(S.w)}: ${time(wa)}–${time(wa + S.w)} · ${T0.closes} ${cd(wa + S.w - n)}`, S.min ? T0.filter.replace('{x}', usd(S.min * 1e6)) : ''].filter(Boolean).join(' · ');
  $('winInfo').hidden = !info; set($('winInfo'), info);
  if (shows('sum')) {
    const a = windowStart(n, S.w, off()), latest = {}; for (const e of store.events.values()) if (e.usd6 >= S.min * 1e6 && (!latest[e.c] || e.t > latest[e.c].t)) latest[e.c] = e;
    for (const c of COINS) {
      const k = cards[c]; if (!k?.e.isConnected) continue; const up = engine.connected(c), r = win(c, a, S.w), p = win(c, a - S.w, S.w), l = latest[c], show = r.state === 'data', z = r.state === 'none' ? usd(0) : '–', w = notes(r);
      cls(k.e, 'card' + (c === S.chart ? ' sel' : '') + (r.state === 'down' ? ' down' : '')); set(k.p, up ? price(quote(c)) : '–');
      cls(k.st, 'st' + ((show && !w) || r.state === 'none' ? '' : ' warn')); set(k.st, show ? w || `${T0.closes} ${cd(a + S.w - n)}` : say(r));
      set(k.L, show ? usd(r.long6) : z); set(k.S, show ? usd(r.short6) : z); set(k.D, show ? usd(r.long6 - r.short6) : z); set(k.N, show ? r.n : r.state === 'none' ? 0 : '–');
      const share = show ? Math.round((100 * r.long6) / (r.long6 + r.short6)) : 0, [x, y] = k.bar.children, wx = share + '%', wy = show ? 100 - share + '%' : '0%'; if (x.style.width !== wx) x.style.width = wx; if (y.style.width !== wy) y.style.width = wy;
      prevLine(k.prev, p, a - S.w, `${T0.prev} ${time(a - S.w)}: `);
      const lt = l ? `${T0.lastLiq}: ${sideTxt(l.s)} ${price(l.usd6 / 1e6 / l.sz)} · ${usd(l.usd6)} · ${dayNo(l.t) === dayNo(n) ? '' : day(l.t, 'short') + ' '}${time(l.t)}` : S.min ? T0.noFeed : T0.noLast; if (k.lt !== lt) { k.lt = lt; if (l) k.last.replaceChildren(`${T0.lastLiq}: `, el('b', l.s, sideTxt(l.s)), lt.slice(`${T0.lastLiq}: ${sideTxt(l.s)}`.length)); else set(k.last, lt); }
    }
  }
  if (shows('feed')) feed(n); if (shows('chart')) drawLive(); map.show(shows('map') && !document.hidden && mapSeen); if (shows('map')) drawMap();
  if (shows('set')) { set($('since'), engine.startedAt ? `${day(engine.startedAt)} ${time(engine.startedAt)}` : '–'); set($('used'), (st.bytes / 1e6).toLocaleString(loc(), { maximumFractionDigits: 1, minimumFractionDigits: 1 }) + ' MB'); }
}
const quote = (c) => { const x = engine.ctx.get(c), p = engine.px.get(c); return x ? x.mark : p?.p; };
function prevLine(node, p, from, head) {
  const T0 = t(), x = head + (p.state === 'data' ? `L ${usd(p.long6)} · S ${usd(p.short6)}` : p.state === 'none' ? '$0' : say(p)), late = p.state === 'data' && p.late, key = x + late;
  if (node.key !== key) { node.key = key; node.replaceChildren(x, ...(late ? [' ', el('span', 'tag', T0.updated)] : [])); }
}
function status(st) {
  const T0 = t(), items = [['', st.up ? T0.on : T0.off, st.up ? 'ok' : 'bad'], [T0.lat, st.up && st.lat != null ? Math.round(st.lat) + ' ms' : '–'], [T0.confirm, st.up && st.conf != null ? (st.conf / 1000).toLocaleString(loc(), { maximumFractionDigits: 1, minimumFractionDigits: 1 }) + ' ' + T0.u.s : '–'], [T0.last, st.lastMsg ? time(st.lastMsg) : '–']], B = $('status');
  if (B.children.length !== items.length) B.replaceChildren(...items.map(() => { const s = el('span'); s.append(document.createTextNode(''), el('b', 'num')); return s; }));
  items.forEach(([k, v, c], i) => { const s = B.children[i]; cls(s, c || ''); const h = k && k + ' '; if (s.firstChild.data !== h) s.firstChild.data = h; set(s.lastChild, v); });
}
let H = null;
function hero(n) {
  const T0 = t(), box = $('hero'), a = minuteOf(n), left = a + MIN - n, r = win(S.asset || null, a, MIN), p = win(S.asset || null, a - MIN, MIN), closing = left <= 2000;
  if (!H) { H = { a: el('span'), b: el('span', 'num'), cd: el('div', 'cd num'), v: el('div', 'v'), f: el('div', 'f num') }; const h = el('div', 'h'); h.append(H.a, H.b); box.replaceChildren(h, H.cd, H.v, H.f); }
  cls(box, closing ? 'close' : ''); set(H.a, `${closing ? T0.final2 : T0.hero} · ${S.asset ? T0.names[S.asset] : T0.all}`); set(H.b, `${time(a)}–${time(a + MIN)}`); set(H.cd, cd(left));
  const key = S.lang + r.state + r.long6 + '/' + r.short6 + (r.state === 'verifying' ? r.pending : '') + '|' + S.min; if (H.key !== key) { H.key = key; H.v.replaceChildren(...(r.state === 'data' ? [['L', T0.longs, r.long6], ['S', T0.shorts, r.short6]].map(([k, l, x]) => { const d = el('div', '', l); d.append(el('b', 'num ' + k, usd(x))); return d; }) : [el('div', 'msg', say(r))])); }
  const w = notes(r); prevLine(H.f, p, a - MIN, (w ? w + ' · ' : '') + `${T0.prev}: `);
}
function feed(n) {
  const T0 = t(), conn = engine.connected(), list = [...store.events.values()].filter((e) => (!S.asset || e.c === S.asset) && e.usd6 >= S.min * 1e6).sort((a, b) => b.t - a.t || (a.id < b.id ? 1 : -1)).slice(0, 200), today = dayNo(n);
  const key = S.lang + S.zone + conn + today + list.map((e) => e.id + e.usd6).join(); if (key === feedKey) return; feedKey = key;
  if (!list.length) return $('feed').replaceChildren(el('p', conn ? 'dim' : 'warn', conn ? T0.noFeed : T0.down));
  const tb = el('table'), hr = el('tr'); for (const k of ['time', 'asset', 'side', 'price', 'amount']) hr.append(el('th', '', T0[k])); tb.append(hr);
  let last = today;
  for (const e of list) {
    const d = dayNo(e.t); if (d !== last) { last = d; const q = el('tr', 'day'), c = el('td', '', day(e.t)); c.colSpan = 5; q.append(c); tb.append(q); }
    const r = el('tr'), pr = el('td', '', price(e.usd6 / 1e6 / e.sz)); if (e.n > 1) pr.title = `${price(e.lo)} – ${price(e.hi)} (${e.n})`; r.dataset.id = e.id; r.append(el('td', '', time(e.t)), el('td', '', T0.names[e.c]), el('td', e.s, sideTxt(e.s)), pr, el('td', '', usd(e.usd6))); tb.append(r);
  }
  $('feed').replaceChildren(...(conn ? [] : [el('p', 'warn', T0.down)]), tb);
}

// ---- sound
let ac; const rung = new Set();
function unlock() { if (!S.snd) return; ac ||= new (window.AudioContext || window.webkitAudioContext)(); if (ac.state !== 'running') ac.resume().catch(() => {}); }
addEventListener('pointerdown', unlock); addEventListener('keydown', unlock);
engine.onEvent = (e) => {
  if (!S.snd || !ac || rung.has(e.id) || e.usd6 < S.sndMin * 1e6 || now() - e.t > MIN || (S.asset && e.c !== S.asset)) return; rung.add(e.id);
  [0, 0.16].forEach((d, i) => { const o = ac.createOscillator(), g = ac.createGain(), at = ac.currentTime + d; o.frequency.value = e.s === 'L' ? [620, 440][i] : [440, 620][i]; g.gain.setValueAtTime(0.2, at); g.gain.exponentialRampToValueAtTime(0.001, at + 0.15); o.connect(g).connect(ac.destination); o.start(at); o.stop(at + 0.16); });
};

// ---- chart
const chart = createChart($('chart'), { autoSize: true, layout: { background: { color: '#141b22' }, textColor: '#94a3b2' }, grid: { vertLines: { color: '#1d2630' }, horzLines: { color: '#1d2630' } }, timeScale: { timeVisible: true, secondsVisible: false, borderColor: '#26313c' }, rightPriceScale: { borderColor: '#26313c' }, crosshair: { mode: 0 }, handleScroll: { vertTouchDrag: false } });
const series = chart.addSeries(CandlestickSeries, { upColor: '#8fa3b8', downColor: '#4a5a6b', borderUpColor: '#8fa3b8', borderDownColor: '#6a7b8d', wickUpColor: '#8fa3b8', wickDownColor: '#6a7b8d' }), marks = createSeriesMarkers(series, []);
const gapS = chart.addSeries(HistogramSeries, { priceScaleId: 'gap', color: '#b18cff', priceLineVisible: false, lastValueVisible: false }); chart.priceScale('gap').applyOptions({ scaleMargins: { top: 0.97, bottom: 0 } });
let C = { key: '' };
async function loadChart() {
  const w = S.w, coin = S.chart, o = off(), key = [coin, w, o].join(), n = now(); C = { key, coin, w, o, base: [], cut: 0, shown: new Map(), ok: w < MIN }; markKey = '';
  series.setData([]); gapS.setData([]); marks.setMarkers([]); chart.applyOptions({ timeScale: { secondsVisible: w < MIN } });
  if (w >= MIN) {
    const step = w <= 5 * MIN ? w : 30 * MIN, iv = { 60000: '1m', 180000: '3m', 300000: '5m', 1800000: '30m' }[step], from = windowStart(n, w, o) - 150 * w;
    try {
      const d = await rest.call({ type: 'candleSnapshot', req: { coin, interval: iv, startTime: from, endTime: n } }, 21 + Math.ceil((150 * w) / step / 60), 0, { per: 60, ws: true, first: true }); if (C.key !== key) return;
      const m = new Map(); for (const x of d) { const k = windowStart(x.t, w, o), b = m.get(k); if (!b) m.set(k, { t: k, o: +x.o, h: +x.h, l: +x.l, c: +x.c }); else { b.h = Math.max(b.h, +x.h); b.l = Math.min(b.l, +x.l); b.c = +x.c; } }
      C.base = [...m.values()]; C.cut = minuteOf(n); C.ok = true;
    } catch { if (C.key === key) setTimeout(() => C.key === key && !C.ok && loadChart(), 3000); }
  }
  if (C.key === key) drawLive();
}
// Bars up to the current window; a window without trades continues at the last price, as on the exchange
function bars() {
  const { coin, w, o } = C, list = engine.bars(coin, w, o, C.base, C.cut), out = [], end = windowStart(now(), w, o); if (!list.length) return out;
  let i = 0, k = Math.max(list[0].t, end - 299 * w), last = null; while (i < list.length && list[i].t < k) last = list[i++].c;
  for (; k <= end; k += w) { const b = list[i]; if (b && b.t === k) { out.push(b); last = b.c; i++; } else if (last != null) out.push({ t: k, o: last, h: last, l: last, c: last }); }
  return out;
}
const bar = (b) => ({ time: (b.t + C.o) / 1000, open: b.o, high: b.h, low: b.l, close: b.c }), sig = (b) => b.o + '|' + b.h + '|' + b.l + '|' + b.c;
function drawLive() {
  if (!C.ok || C.key !== [S.chart, S.w, off()].join() || !engine.connected(S.chart)) return; const list = bars(); if (!list.length) return;
  if (!C.shown.size) {
    if (!chart.timeScale().width()) return; // still hidden: draw when the size is known
    const c = list[list.length - 1].c, dec = c < 10 ? 5 : c < 200 ? 3 : 2; series.applyOptions({ priceFormat: { type: 'price', precision: dec, minMove: 10 ** -dec } });
    series.setData(list.map(bar)); for (const b of list) C.shown.set(b.t, sig(b)); const N = mode === 'phone' ? 45 : 90; chart.timeScale().setVisibleLogicalRange({ from: list.length - N, to: list.length + 3 });
  } else {
    const newest = Math.max(...[...C.shown.keys()].slice(-3));
    for (const b of list.slice(-40)) { const s = sig(b); if (C.shown.get(b.t) === s) continue; if (b.t < newest && !C.shown.has(b.t)) continue; series.update(bar(b), b.t < newest); C.shown.set(b.t, s); }
  }
  markers(list);
}
function markers(list) {
  const key = [C.key, engine.version, S.min, S.lang, list.length, list[list.length - 1].t].join(); if (key === markKey) return; markKey = key;
  const m = new Map(), first = list[0].t, has = C.shown, cur = windowStart(now(), C.w, C.o);
  for (const e of store.events.values()) { if (e.c !== C.coin || e.usd6 < S.min * 1e6 || e.t < first) continue; const k = windowStart(e.t, C.w, C.o); if (!has.has(k)) continue; const id = k + e.s; m.set(id, { k, s: e.s, u: (m.get(id)?.u || 0) + e.usd6 }); }
  const gaps = new Set(); for (const [x] of engine.gaps(C.coin, first)) if (C.w >= MIN) { const k = windowStart(x, C.w, C.o); if (has.has(k)) gaps.add(k); } else for (let k = x; k < x + MIN && k <= cur; k += C.w) if (has.has(k)) gaps.add(k);
  gapS.setData([...gaps].sort((a, b) => a - b).map((k) => ({ time: (k + C.o) / 1000, value: 1 })));
  const named = []; for (const x of [...m.values()].sort((a, b) => b.u - a.u)) if (x.u >= 1e9 && named.length < 12 && !named.some((y) => y.s === x.s && Math.abs(y.k - x.k) < 9 * C.w)) named.push(x); // the largest get a label, never two on top of each other
  marks.setMarkers([...m.values()].map((x) => ({ time: (x.k + C.o) / 1000, position: x.s === 'L' ? 'belowBar' : 'aboveBar', shape: 'circle', color: x.s === 'L' ? '#ff5c66' : '#2fcf8b', size: Math.min(4, Math.max(0.5, Math.log10(x.u / 1e6 + 1) - 1.5)), text: named.includes(x) ? usd(x.u) : '' })).sort((a, b) => a.time - b.time));
}

// ---- pending liquidation map
let mapSeen = true; if ('IntersectionObserver' in window) new IntersectionObserver((e) => { mapSeen = e[e.length - 1].isIntersecting; }).observe($('p-map'));
function drawMap() {
  const T0 = t(), M = $('map'), up = engine.connected(S.chart), key = [S.chart, S.range, S.lang, S.zone, up, map.version, Math.floor(now() / 2000)].join(); if (key === mapKey) return; mapKey = key;
  const d = map.view(S.chart); if (!up || !d) { set($('mapMeta'), up ? '…' : T0.down); return M.replaceChildren(); }
  set($('mapMeta'), `${T0.refreshed}: ${d.last ? time(d.last) : '–'} · ${T0.cover}: long ${(d.covL * 100).toFixed(0)}% · short ${(d.covS * 100).toFixed(0)}%` + (map.left ? ` · ${T0.scan.replace('{n}', map.left)}` : ''));
  const step = { 2: 1, 5: 2, 10: 4, 30: 12 }[S.range], N = Math.round(S.range / 0.25 / step), g = new Map(); for (const [i, l, s] of d.bins) { const k = Math.floor(i / step); if (k < -N || k >= N) continue; const b = g.get(k) || [0, 0]; b[0] += l; b[1] += s; g.set(k, b); }
  if (!g.size) return M.replaceChildren(el('p', 'dim', T0.mapEmpty)); const max = Math.max(...[...g.values()].map((b) => b[0] + b[1])), out = [];
  for (let k = N - 1; k >= -N; k--) {
    if (k === -1) out.push(el('div', 'mnow num', `${T0.now} ${price(d.mark)}`)); const [l, s] = g.get(k) || [0, 0], r = el('div', 'mr'), b = el('div');
    for (const [v, c] of [[l, '--L'], [s, '--S']]) if (v) { const i = el('i'); i.style.cssText = `width:${(100 * v) / max}%;background:var(${c})`; b.append(i); }
    r.append(el('span', 'dim', price(d.mark * (1 + (k + 0.5) * step * 0.0025))), b, el('span', '', l + s ? usd((l + s) * 1e6) : '')); r.title = `long ${usd(l * 1e6)} · short ${usd(s * 1e6)}`; out.push(r);
  }
  M.replaceChildren(...out);
}

// ---- controls
for (const id of ['zoneTop', 'zone']) $(id).onchange = (e) => { S.zone = +e.target.value; write('zone', S.zone); build(); loadChart(); };
$('min').oninput = (e) => { S.min = Math.max(0, +e.target.value || 0); write('min', S.min); feedKey = markKey = ''; render(); };
$('sndMin').oninput = (e) => { S.sndMin = Math.max(0, +e.target.value || 0); write('sndMin', S.sndMin); };
$('snd').onchange = (e) => { S.snd = e.target.checked; write('snd', S.snd); unlock(); };
$('wake').onchange = (e) => { S.wake = e.target.checked; write('wake', S.wake); keepOn(); };
let lock = null;
async function keepOn() {
  if (!S.wake || document.hidden) { const l = lock; lock = null; return l?.release().catch(() => {}); }
  if (lock && !lock.released) return; try { lock = await navigator.wakeLock.request('screen'); } catch { lock = null; } // refused, for example in battery saver
}

// ---- lifecycle: phones suspend hidden pages, so save early, pause when away, and catch up on return
function save() {
  if (blocked) return; const n = now(); if (store.dirty || n - (save.at || 0) > 25000) { save.at = n; const d = store.save(n); if (!write('data', d)) { d.fills = d.fills.slice(-3000); d.open = []; write('data', d); } store.dirty = false; }
  write('rest', { at: Date.now(), tokens: rest.tokens, refill: rest.refill }); write('cost', Object.fromEntries([...engine.cost].slice(-300))); write('pos', map.save());
}
let hideT, blocked = false;
const begin = () => { if (blocked) return; if (!engine.running) engine.start(); else live.wake(); keepOn(); };
document.addEventListener('visibilitychange', () => {
  clearTimeout(hideT); if (document.hidden) { save(); hideT = setTimeout(() => { if (!S.snd) engine.stop(); }, 60 * SEC); } else { begin(); render(); }
});
addEventListener('pagehide', save); addEventListener('pageshow', (e) => { if (e.persisted) begin(); });
addEventListener('online', begin); addEventListener('offline', () => { if (engine.running) live.drop(true); });
// The exchange limits requests per connection address, so only one tab works at a time.
const me = Math.random(), chan = 'BroadcastChannel' in window ? new BroadcastChannel('liq') : null;
if (chan) chan.onmessage = (e) => { if (e.data?.take && e.data.take !== me && !blocked) { save(); blocked = true; engine.stop(); $('other').hidden = false; } };
const take = () => { chan?.postMessage({ take: me }); if (blocked) location.reload(); };
$('takeOver').onclick = take;

const onUp = live.onUp; live.onUp = () => { onUp(); setTimeout(loadChart, 300); };
layout(); take(); engine.start(); keepOn();
const loop = () => { if (!document.hidden && !blocked) try { render(); } catch (e) { console.error(e); } setTimeout(loop, 200 - (now() % 200)); }; // in step with the exchange clock, so every second changes on time
loop();
setInterval(() => { engine.prune(); map.prune(); save(); }, 30 * SEC);
window.__liq = { S, engine, store, live, rest, map, win, now };
