import test from 'node:test';
import assert from 'node:assert/strict';
import { COINS, WINDOWS, ZONES, MIN, HOUR, minuteOf, usd6, windowStart, totals, windowState, zoneName, fmtTime } from '../src/shared.js';
import { Store } from '../src/store.js';
import { Engine } from '../src/engine.js';
import { Rest } from '../src/net.js';
const T0 = Math.floor(Date.now() / MIN) * MIN - 5 * MIN, C = COINS[0], A = '0xaa', B = '0xbb', V = '0xcc';
const mk = () => { const store = new Store(), asked = []; const live = { subs: [], sub(s) { this.subs.push(s); }, unsub() {}, start() {}, stop() {}, up: true, lastMsg: Date.now(), bytes: 0 }, rest = { q: [[], [], []], pump() {}, tokens: 400, bytes: 0, spent: 0, clear() {}, call: async (b) => (asked.push(b), []) }; const e = new Engine({ store, live, rest }); e.upAt = e.startedAt = Date.now(); e.cur = minuteOf(Date.now()); return { e, store, asked }; };
const trade = (tid, t = T0, o = {}) => ({ coin: C, side: 'A', px: '84.5', sz: '10', time: t, hash: '0x1', tid, users: [A, V], ...o });
const fill = (tid, side, t = T0, liq = null, o = {}) => ({ coin: C, px: '84.5', sz: '10', side, time: t, hash: '0x1', tid, crossed: false, ...(liq ? { liquidation: { liquidatedUser: liq, markPx: '84.5', method: 'market' } } : {}), ...o });

test('dollar amounts are exact', () => { assert.equal(usd6('84.123', '0.017'), 1430091); assert.equal(usd6('3599.1', '100'), 359910000000); assert.equal(usd6('1.07123', '12345.6789'), 13225061608); });
test('windows follow the clock of the chosen zone', () => {
  const t = Date.UTC(2026, 0, 5, 10, 47, 13); const at = (w, z) => fmtTime(windowStart(t, w, z * MIN), z * MIN);
  assert.equal(at(2 * HOUR, 60), '10:00:00'); assert.equal(at(2 * HOUR, 0), '10:00:00'); assert.equal(at(2 * HOUR, 180), '12:00:00'); assert.equal(at(HOUR, 330), '16:00:00'); assert.equal(at(2 * HOUR, 330), '16:00:00'); assert.equal(at(30 * MIN, 480), '18:30:00'); assert.equal(at(MIN, 60), '11:47:00'); assert.equal(at(15000, 60), '11:47:00');
  for (const z of ZONES) for (const w of WINDOWS) { const s = windowStart(t, w, z * MIN); assert.ok(s <= t && t < s + w); assert.equal((s + z * MIN) % w, 0); }
  assert.deepEqual(ZONES.map(zoneName), ['UTC+1', 'UTC−5', 'UTC+0', 'UTC+3', 'UTC+5:30', 'UTC+8']);
});
test('zones never shift for daylight saving', () => { for (const m of [0, 3, 6, 9]) assert.equal(fmtTime(Date.UTC(2026, m, 1, 12), HOUR), '13:00:00'); });
test('"none" and "down" are never mixed up', () => {
  const ok = { connected: true, n: 0, missing: 0, unknown: false, pending: 0 }; assert.equal(windowState(ok), 'none'); assert.equal(windowState({ ...ok, connected: false }), 'down'); assert.equal(windowState({ ...ok, connected: false, n: 3 }), 'down');
  assert.equal(windowState({ ...ok, unknown: true }), 'gap'); assert.equal(windowState({ ...ok, missing: 2 }), 'gap'); assert.equal(windowState({ ...ok, pending: 1 }), 'verifying'); assert.equal(windowState({ ...ok, n: 1, missing: 2 }), 'data');
});
test('one trade is counted once: trade first, then both sides report it', () => {
  const { e, store } = mk(); e.onTrade(trade(1), T0 + 300); e.onTrade(trade(1), T0 + 400); e.onFill(fill(1, 'B', T0, V), A, 'stream'); e.onFill(fill(1, 'A', T0, V), V, 'lookup'); e.onFill(fill(1, 'A', T0, V), V, 'heal');
  assert.equal(store.get(C, T0).n, 1); assert.equal(store.events.size, 1); const r = totals(store.events.values(), { from: T0, to: T0 + MIN }); assert.equal(r.long6, usd6('84.5', '10')); assert.equal(r.n, 1); assert.equal(e.pending.size, 0);
});
test('one trade is counted once: wallet record first, then the trade', () => { const { e, store } = mk(); e.onFill(fill(2, 'A', T0, V), B, 'stream'); e.onTrade(trade(2), T0 + 500); assert.equal(store.get(C, T0).n, 1); assert.equal(e.pending.size, 0); const [x] = store.events.values(); assert.equal(x.s, 'S'); });
test('side: the liquidated wallet sold = long, bought = short', () => {
  for (const [side, user, want] of [['A', V, 'L'], ['B', V, 'S'], ['B', A, 'L'], ['A', A, 'S']]) { const { e, store } = mk(); e.onFill(fill(3, side, T0, V), user, 'lookup'); assert.equal([...store.events.values()][0].s, want); }
});
test('all fills of one liquidation become one event; for older ones the liquidated wallet is asked for the rest', () => {
  const { e, store } = mk(); e.onFill(fill(1, 'B', T0, V), A, 'stream'); e.onFill(fill(2, 'B', T0, V, { px: '84.4' }), A, 'stream'); e.running = true; const job = e.background(); assert.equal(job.body.user, V); assert.equal(e.background(), null); job.res([]);
  assert.equal(store.events.size, 1); const [x] = store.events.values(); assert.equal(x.n, 2); assert.equal(x.usd6, usd6('84.5', '10') + usd6('84.4', '10')); assert.equal(e.todo.size, 0);
});
test('a normal trade never becomes a liquidation', () => { const { e, store } = mk(); e.onTrade(trade(1), T0 + 300); e.onFill(fill(1, 'B'), A, 'stream'); assert.equal(store.events.size, 0); assert.equal(e.pending.size, 0); });
test('completeness: a minute is only complete when our count equals the exchange candle', () => {
  const { e, store } = mk(); for (const c of COINS) e.acks.add(c); e.onTrade(trade(1), T0 + 300); e.onFill(fill(1, 'B'), A, 'stream'); const candle = (n) => e.onCandle({ s: C, i: '1m', t: T0, o: 1, h: 1, l: 1, c: 1, n }, T0 + 2 * MIN, true);
  assert.equal(e.cover(C, T0, T0 + MIN).unknown, true); candle(3); e.settle(); assert.deepEqual(e.cover(C, T0, T0 + MIN), { missing: 2, unknown: false, pending: 0 }); candle(1); e.settle(); assert.deepEqual(e.cover(C, T0, T0 + MIN), { missing: 0, unknown: false, pending: 0 }); assert.equal(store.get(C, T0).done, true);
  e.onTrade(trade(1), T0 + 300); e.onFill(fill(1, 'B', T0, V), A, 'heal'); assert.equal(store.get(C, T0).n, 1);
});
test('a trade that arrives after its minute was proven complete is still added, once', () => {
  const { e, store } = mk(); e.onTrade(trade(1), T0 + 300); e.onFill(fill(1, 'B'), A, 'stream'); const candle = (n) => e.onCandle({ s: C, i: '1m', t: T0, o: 1, h: 1, l: 1, c: 1, n }, T0 + 2 * MIN, true); candle(1); e.settle(); assert.equal(store.get(C, T0).done, true);
  e.onTrade(trade(1), T0 + 90000); assert.equal(store.get(C, T0).done, true); e.onTrade(trade(2), T0 + 90000); assert.equal(store.get(C, T0).done, false); assert.equal(store.get(C, T0).n, 2); assert.equal(e.cover(C, T0, T0 + MIN).pending, 1); assert.equal(e.cover(C, T0, T0 + MIN).unknown, true);
  e.onFill(fill(2, 'A', T0, V), V, 'lookup'); e.onTrade(trade(2), T0 + 91000); candle(2); e.settle(); assert.equal(store.get(C, T0).done, true); assert.equal(store.events.size, 1); assert.equal(store.get(C, T0).n, 2);
  store.prune(T0 + 20 * MIN); assert.equal(store.get(C, T0).seen, null); e.onTrade(trade(2), T0 + 92000); assert.equal(store.get(C, T0).n, 2);
});
test('silence across a minute change: both minutes count as unknown until proven', () => {
  const { e, store } = mk(), m0 = e.cur; e.live.up = true; for (const c of COINS) { e.acks.add(c); e.cov.set(c, { from: m0 - 10 * MIN, last: 0, ok: true }); } store.at(C, m0 - MIN).live = true; store.at(C, m0 - 2 * MIN).live = true; assert.equal(e.cover(C, m0 - MIN, m0 + MIN).unknown, false);
  e.live.onGap(m0 - 3000); assert.equal(e.cover(C, m0 - MIN, m0).unknown, true); assert.equal(e.cover(C, m0, m0 + MIN).unknown, true); assert.equal(e.cover(C, m0 - 2 * MIN, m0 - MIN).unknown, false); assert.ok(e.auditAt > 0);
});
test('reconnect: continuity is only assumed when the repeated trades overlap with what was already there', () => {
  const { e } = mk(), m0 = e.cur, msg = (...t) => e.onMsg({ channel: 'trades', data: t.map((x, i) => trade(x % 1e6 + i, x)) }, m0 + 1000, 1); msg(m0 - 5 * MIN, m0 - 4 * MIN, m0 - 2 * MIN); assert.equal(e.sure(C, m0 - 4 * MIN), true); assert.equal(e.sure(C, m0 - 5 * MIN), false);
  e.live.downSince = m0 - MIN - 1000; e.onDown(); assert.equal(e.sure(C, m0), false); e.onUp(); msg(m0 - 3 * MIN, m0 - 2 * MIN, m0 - 100); assert.equal(e.sure(C, m0 - 4 * MIN), true); assert.equal(e.cover(C, m0 - 2 * MIN, m0).unknown, false);
  e.onDown(); e.onUp(); msg(m0 - 100, m0 + 200); assert.equal(e.sure(C, m0 - MIN), false); assert.equal(e.sure(C, m0), true);
});
test('too many requests: pauses once, asks less often, still gets every answer', async () => {
  let n = 0; const rest = new Rest({ up: true, post: async () => (++n <= 4 ? { type: 'error', payload: '429 Too Many Requests' } : { type: 'info', payload: { data: [n] } }) }); rest.back = 60; rest.viaFetch = rest.viaSocket;
  const t = Date.now(), all = await Promise.all([1, 2, 3, 4].map(() => rest.call({ type: 'x' }, 2, 0, { ws: true }))); assert.equal(all.length, 4); assert.ok(all.every((x) => x[0] > 4)); assert.ok(Date.now() - t >= 60); assert.equal(rest.limited, 4); assert.equal(rest.back, 120); assert.ok(rest.refill >= 850 && rest.refill < 852);
});
test('never more than 1200 request weight within a minute', () => {
  const real = Date.now; let now = real(); Date.now = () => now; try {
    const rest = new Rest({ up: true }), spent = []; clearTimeout(rest.timer); rest.run = (j) => { rest.tokens -= j.weight; rest.ran[j.prio] = now; spent.push([now, j.weight]); }; rest.pull = (p) => (now % 90000 < 45000 ? null : { body: {}, weight: p ? 26 : 22 });
    for (let i = 0; i < 3600; i++) { now += 100; rest.pump(); clearTimeout(rest.timer); } let top = 0; for (const [t] of spent) top = Math.max(top, spent.filter(([x]) => x >= t && x < t + 60000).reduce((s, x) => s + x[1], 0)); assert.ok(top > 900 && top <= 1230, String(top));
  } finally { Date.now = real; }
});
test('transfers to the exchange backstop are counted but do not hide missing trades', () => {
  const { e, store } = mk(); e.onFill(fill(9, 'A', T0, V, { liquidation: { liquidatedUser: V, markPx: '84', method: 'backstop' } }), V, 'lookup'); assert.equal(store.events.size, 1); const M = store.get(C, T0); M.off = 1; M.rest = true; assert.equal(store.lack(M), 1);
  e.onTrade(trade(9), T0 + 500); assert.equal(store.lack(M), 0); assert.equal(M.n, 1);
});
test('a minute only counts as proven after the backstop records were read; a lost backstop liquidation is found there, once', async () => {
  const { e, store } = mk(), S = T0 - MIN; e.startedAt = S; e.onTrade(trade(1), T0 + 300); e.onFill(fill(1, 'B'), A, 'stream'); const M = store.get(C, T0); M.off = 1; M.rest = true; e.settle(); assert.equal(M.done, false);
  let ask = null; e.rest.call = async (b) => { ask = b; return [fill(7, 'B', T0 + 5, V, { liquidation: { liquidatedUser: V, markPx: '84', method: 'backstop' } })]; }; await e.backstop(); assert.equal(ask.user, '0x4000000000000000000000000000000000000001'); assert.ok(ask.startTime <= S);
  assert.equal(M.done, true); assert.equal(store.lack(M), 0); assert.equal(store.events.size, 1); assert.equal([...store.events.values()][0].s, 'L'); const last = e.backTo; e.backTo = S; await e.backstop(); assert.equal(e.backTo, last); assert.equal([...store.events.values()][0].n, 1);
  e.backTo = S; e.rest.call = async () => { throw new Error('offline'); }; await assert.rejects(e.backstop()); assert.equal(e.backTo, S); assert.equal(e.backBusy, false);
});
test('unknown time is reported as unknown, never as "none"', () => { const { e } = mk(); assert.equal(e.cover(C, T0, T0 + MIN).unknown, true); assert.equal(e.cover(null, T0 - HOUR, T0).unknown, true); });
test('late additions are marked, also after saving and loading; nothing is counted twice', () => {
  const { e, store } = mk(); e.onFill(fill(1, 'A', T0, V), V, 'lookup'); e.onTrade(trade(2), T0 + 300); e.onFill(fill(2, 'B'), A, 'stream'); const now = Date.now(), s2 = new Store(); s2.load(JSON.parse(JSON.stringify(store.save(now))), now);
  assert.deepEqual([...s2.events.values()], [...store.events.values()]); assert.equal(s2.get(C, T0).n, 2); assert.equal(s2.add(C, T0, 1, 0), false); assert.equal(s2.add(C, T0, 2, 0), false);
  const q = { from: T0, to: T0 + MIN }; assert.equal(totals(s2.events.values(), { ...q, since: T0 }).late, true); assert.equal(totals(s2.events.values(), { ...q, since: now }).late, false);
});
test('window totals equal the raw list for every window length and zone', () => {
  const store = new Store(), raw = []; for (let i = 0; i < 3000; i++) { const f = { c: COINS[i % 7], t: T0 - Math.floor(Math.random() * 7e6), tid: i, px: (80 + Math.random()).toFixed(3), sz: (Math.random() * 9).toFixed(2), s: i % 2 ? 'L' : 'S', u: '0x' + (i % 50), m: 'market', cl: T0 }; f.usd6 = usd6(f.px, f.sz); raw.push(f); store.addLiq(f); store.addLiq(f); }
  for (const z of ZONES) for (const w of WINDOWS) for (let i = 0; i < 4; i++) { const a = windowStart(T0 - i * w, w, z * MIN), r = totals(store.events.values(), { coin: C, from: a, to: a + w }), x = raw.filter((f) => f.c === C && f.t >= a && f.t < a + w); assert.equal(r.long6, x.filter((f) => f.s === 'L').reduce((p, f) => p + f.usd6, 0)); assert.equal(r.short6, x.filter((f) => f.s === 'S').reduce((p, f) => p + f.usd6, 0)); }
});
