// A MOCK exchange for tests only. The site itself has no switch to use it; tests intercept its network traffic.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { COINS, MIN } from '../src/shared.js';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = (n) => Math.floor(Math.random() * n), BACKSTOP = '0x4000000000000000000000000000000000000001', TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png', txt: 'text/plain', webmanifest: 'application/manifest+json' };
// Serves dist/ under a sub-path, like GitHub Pages does
export const serve = (port) => http.createServer((q, r) => { const p = q.url.split('?')[0].replace(/^\/site\//, ''), f = 'dist/' + (p || 'index.html'); if (!q.url.startsWith('/site/') || !existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': TYPES[f.split('.').pop()] || 'text/plain' }); r.end(readFileSync(f)); }).listen(port);

export class Mock {
  constructor({ rate = 450, liq = 0.35, quiet = 'xyz:EUR', skew = 0 } = {}) {
    Object.assign(this, { rate, liq, quiet, skew, truth: [], socks: new Set(), tid: 1, down: false, mute: false, lose: 0, hold: null, log: [], posts: 0, maxUsers: 0 });
    this.px = { 'xyz:CL': 84.5, 'xyz:SILVER': 41.4, 'xyz:GOLD': 3599, 'xyz:BRENTOIL': 91.4, 'xyz:AAPL': 341, 'xyz:TSLA': 392, 'xyz:EUR': 1.07 };
    this.W = Array.from({ length: 40 }, (_, i) => '0x' + String(i + 1).padStart(40, '0'));
    const old = this.now(); for (let i = 700; i > 0; i--) this.make(old - i * 9000 - R(4000), true); // two hours of history
    this.timer = setInterval(() => this.make(this.now()), rate);
  }
  now() { return Date.now() + this.skew; } // the exchange's clock
  stop() { clearInterval(this.timer); for (const s of this.socks) s.close(); }
  fills(u, a = 0, b = Infinity) { return this.truth.filter((x) => (x.b === u || x.s === u) && x.t >= a && x.t <= b && !(x.zero && u === (x.side === 'B' ? x.b : x.s))).map((x) => ({ coin: x.coin, px: x.px, sz: x.sz, side: x.b === u ? 'B' : 'A', time: x.t, hash: x.hash, tid: x.tid, crossed: (x.side === 'B') === (x.b === u), ...(x.liq ? { liquidation: { liquidatedUser: x.liq, markPx: x.px, method: x.m } } : {}) })); }
  bars(c, step, a, b) {
    const m = new Map(); let last = null;
    for (const x of this.truth) if (x.coin === c && x.pub && x.t >= a && x.t <= b) { const k = Math.floor(x.t / step) * step, y = m.get(k) || { t: k, s: c, i: step === MIN ? '1m' : 'x', o: x.px, h: x.px, l: x.px, c: x.px, v: 0, n: 0 }; y.n++; y.v += +x.sz; y.c = x.px; if (+x.px > +y.h) y.h = x.px; if (+x.px < +y.l) y.l = x.px; m.set(k, y); }
    const out = []; for (let k = Math.floor(a / step) * step; k <= b; k += step) { const y = m.get(k) || { t: k, s: c, i: step === MIN ? '1m' : 'x', o: last ?? String(this.px[c]), h: last ?? String(this.px[c]), l: last ?? String(this.px[c]), c: last ?? String(this.px[c]), v: '0', n: 0 }; out.push(y); last = y.c; } return out;
  }
  answer(m) {
    this.posts++;
    if (m.type === 'exchangeStatus') return { specialStatuses: null, time: this.now() };
    if (m.type === 'userFillsByTime') { const lag = this.now() - 80; return this.fills(m.user, m.startTime, Math.min(lag, m.endTime ?? Infinity)).slice(0, 2000); }
    if (m.type === 'candleSnapshot') { const s = { '1m': 1, '3m': 3, '5m': 5, '30m': 30 }[m.req.interval] * MIN; return this.bars(m.req.coin, s, m.req.startTime, Math.min(this.now(), m.req.endTime)); }
    if (m.type === 'clearinghouseState') return { assetPositions: COINS.map((c) => { const szi = (R(2) ? 1 : -1) * (1 + R(9)); return { position: { coin: c, szi: String(szi), liquidationPx: String(this.px[c] * (szi > 0 ? 1 - Math.random() * 0.08 : 1 + Math.random() * 0.08)) } }; }) };
    return [];
  }
  async attach(ctx) {
    await ctx.route('https://api.hyperliquid.xyz/info', async (r) => { if (this.down) return r.abort(); await sleep(60 + R(80)); r.fulfill({ json: this.answer(r.request().postDataJSON()), headers: { 'access-control-allow-origin': '*' } }).catch(() => {}); });
    await ctx.routeWebSocket('wss://api.hyperliquid.xyz/ws', (w) => {
      if (this.down) return w.close(); const s = { subs: [], w, close: () => w.close(), say: (o) => { if (!this.mute && this.socks.has(s)) w.send(JSON.stringify(o)); } }; this.socks.add(s); w.onClose(() => this.socks.delete(s));
      w.onMessage(async (b) => {
        const m = JSON.parse(b), x = m.subscription; await sleep(20 + R(40)); if (this.mute) return;
        if (m.method === 'ping') return s.say({ channel: 'pong' });
        if (m.method === 'post') { await sleep(60 + R(80)); return s.say({ channel: 'post', data: { id: m.id, response: { type: 'info', payload: { type: m.request.payload.type, data: this.answer(m.request.payload) } } } }); }
        if (m.method === 'unsubscribe') { s.subs = s.subs.filter((y) => JSON.stringify(y) !== JSON.stringify(x)); return; }
        if (x.type === 'userFills') { const n = s.subs.filter((y) => y.type === 'userFills').length; if (n >= 10) return s.say({ channel: 'error', data: 'Cannot track more than 10 total users.' }); this.maxUsers = Math.max(this.maxUsers, n + 1); }
        s.subs.push(x); s.say({ channel: 'subscriptionResponse', data: { method: 'subscribe', subscription: x } });
        if (x.type === 'activeAssetCtx') this.ctx(s, x.coin); if (x.type === 'trades') this.send(s, this.truth.filter((y) => y.coin === x.coin && y.pub && !y.lost).slice(-30));
        if (x.type === 'userFills') s.say({ channel: 'userFills', data: { isSnapshot: true, user: x.user, fills: this.fills(x.user).slice(-30) } });
      });
    });
  }
  ctx(s, c) { s.say({ channel: 'activeAssetCtx', data: { coin: c, ctx: { markPx: String(this.px[c]), openInterest: '100' } } }); }
  send(s, l) { if (l.length) s.say({ channel: 'trades', data: l.map((x) => ({ coin: x.coin, side: x.side, px: x.px, sz: x.sz, time: x.t, hash: x.hash, tid: x.tid, users: [x.b, x.s] })) }); }
  make(t, past, force) {
    const W = this.W, coin = force || COINS[R(7)]; if (coin === this.quiet && !force) return; const liq = !!force || Math.random() < this.liq, zero = !liq && Math.random() < 0.08, back = liq && !force && Math.random() < 0.04, k = liq && !back ? 1 + R(6) : 1, side = R(2) ? 'A' : 'B', taker = W[R(40)], out = [];
    for (let i = 0; i < k; i++) { let mk; do mk = back ? BACKSTOP : W[Math.random() < 0.7 ? R(6) : R(40)]; while (mk === taker); this.px[coin] *= 1 + (Math.random() - 0.5) / 2000; out.push({ coin, t, tid: this.tid++, side, px: this.px[coin].toFixed(coin === 'xyz:EUR' ? 5 : 3), sz: (Math.random() * (liq ? 300 : 5) + 0.01).toFixed(2), hash: zero ? '0x' + '0'.repeat(64) : '0x' + t.toString(16) + i, b: side === 'B' ? taker : mk, s: side === 'B' ? mk : taker, liq: liq ? taker : null, m: back ? 'backstop' : 'market', zero, pub: !back }); }
    if (!past && this.lose > 0) { this.lose--; for (const x of out) x.lost = true; }
    this.truth.push(...out); if (past) return out; const lag = this.hold ?? 60 + R(200); setTimeout(() => this.emit(out, coin, t), lag); return out;
  }
  emit(out, coin, t) {
    for (const s of this.socks) { // followed wallets hear about their fills just before the public trade message, as on the real exchange
      for (const x of s.subs) if (x.type === 'userFills' && !out[0].lost) { const f = this.fills(x.user, t, t).filter((f) => out.some((o) => o.tid === f.tid)); if (f.length) s.say({ channel: 'userFills', data: { user: x.user, fills: f } }); }
      for (const x of s.subs) { if (x.coin !== coin) continue; const pub = out.filter((o) => o.pub && !o.lost); if (x.type === 'trades') { this.send(s, pub); if (R(4) === 0) this.send(s, pub); } if (x.type === 'candle' && out[0].pub) s.say({ channel: 'candle', data: this.bars(coin, MIN, Math.floor(t / MIN) * MIN, t).at(-1) }); if (x.type === 'activeAssetCtx') this.ctx(s, coin); }
    }
  }
  outage(on) { this.down = on; if (on) { for (const s of [...this.socks]) s.close(); this.socks.clear(); } }
  // Compares everything the page claims with the raw list. Only events within reach of the page (last 2 h) are compared.
  async compare(page, from, to, w = MIN) {
    const got = await page.evaluate(([from, to, w, COINS]) => { const o = []; for (const c of COINS) for (let a = Math.ceil(from / w) * w; a + w <= to; a += w) { const r = __liq.win(c, a, w); o.push([c, a, r.long6, r.short6, r.n, r.state, r.missing, r.unknown, r.pending]); } return o; }, [from, to, w, COINS]);
    const res = { windows: got.length, exact: 0, flagged: 0, wrong: [], over: [], falseNone: 0, falseFlag: 0 };
    for (const [c, a, L, S, n, st, miss, unk, pend] of got) {
      let l = 0, s = 0; for (const x of this.truth) if (x.liq && x.coin === c && x.t >= a && x.t < a + w) { const u = Math.round(+(x.px * x.sz).toFixed(6) * 1e6); if (x.side === 'A') l += u; else s += u; }
      const same = Math.abs(L - l) <= 8 && Math.abs(S - s) <= 8, flag = miss || unk || pend || st === 'down'; if (flag) { res.flagged++; if (same) res.falseFlag++; }
      if (same) res.exact++; else if (!flag) res.wrong.push([c, new Date(a).toISOString().slice(11, 19), L - l, S - s, n, st]); if (L > l + 8 || S > s + 8) res.over.push([c, a, L - l, S - s]); if (st === 'none' && l + s > 0) res.falseNone++;
    }
    return res;
  }
}
