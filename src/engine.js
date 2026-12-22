import { COINS, SEC, MIN, DAY, minuteOf, usd6, windowStart } from './shared.js';

export const BACKSTOP = '0x4000000000000000000000000000000000000001'; // official: 0x400..00 + dex index (xyz = 1)
const SLOTS = 9;          // official limit: 10 followed wallets per IP; one slot always follows BACKSTOP
const BACK = 130 * MIN;   // how far back the page tries to prove or repair data
const ours = new Set(COINS), idx = new Map(COINS.map((c, i) => [c, i]));
const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : null);
const push = (a, v, n) => { a.push(v); if (a.length > n) a.shift(); };
const sum = (a) => a.reduce((x, y) => x + y, 0);

// Turns the exchange's public feeds into proven liquidations.
// Only the exchange's own liquidation flag on a wallet fill makes a trade a liquidation. Nothing is guessed.
export class Engine {
  constructor({ store, live, rest, cost = {} }) {
    Object.assign(this, { store, live, rest });
    this.off = 0; this.startedAt = 0; this.cov = new Map(); // per asset: since when our trade list has no hole, and until which trade it reaches
    this.running = false; this.version = 0;
    this.pending = new Map(); this.busy = new Map(); this.inflight = 0; this.lag = 120; this.asked = new Set(); this.victims = new Map(); this.healed = new Set(); this.taken = new Set(); this.todo = new Map(); this.healing = 0; this.idle = [0, 0]; rest.pull = (prio) => (prio ? this.background() : this.classify());
    this.followed = new Map(); this.slots = SLOTS; this.recent = []; this.cost = new Map(Object.entries(cost)); // bytes per minute a wallet's records take
    this.ctx = new Map(); this.px = new Map(); this.m1 = new Map(COINS.map((c) => [c, new Map()]));
    this.lat = []; this.conf = []; this.acks = new Set(); this.primed = new Set(); this.drift = [];
    this.healLeft = 3e6; // bytes of mobile data that repairing older minutes may use
    this.stats = { trades: 0, dup: 0, stream: 0, lookup: 0, liq: 0, unresolved: 0, lookups: 0 };
    this.onEvent = this.onTraders = () => {};
    live.onMsg = (m, at, size) => this.onMsg(m, at, size);
    live.onUp = () => this.onUp(); live.onDown = () => this.onDown(); live.onGap = (since) => { this.doubt(since + this.off); this.auditAt = Date.now() + 800; };
    for (const coin of COINS) { live.sub({ type: 'trades', coin }); live.sub({ type: 'activeAssetCtx', coin }); live.sub({ type: 'candle', coin, interval: '1m' }); }
    live.sub({ type: 'userFills', user: BACKSTOP });
  }
  now() { return Date.now() + this.off; }
  start() {
    if (this.running) return; this.running = true; this.startedAt ||= this.now(); this.cur = minuteOf(this.now()); this.lastTick = Date.now();
    this.timer = setInterval(() => this.tick(), 200); this.live.start();
  }
  stop() { if (!this.running) return; this.running = false; clearInterval(this.timer); this.live.stop(); this.rest.clear(1); this.rest.clear(2); }

  onUp() {
    this.acks.clear(); this.primed.clear(); this.upAt = Date.now(); this.nextFull = 0;
    this.syncClock(); this.auditAt = Date.now() + 900;
    this.pickAt = Date.now() + 700; // the first messages carry the last 30 trades per asset: enough to see who is active now
  }
  onDown() {
    for (const v of this.cov.values()) v.ok = false; this.unsure(this.live.downSince + this.off); this.healLeft = Math.max(this.healLeft, 1.5e6);
    for (const f of this.followed.values()) f.ack = false;
  }
  // Something may have been missed from this moment on: every minute since then must be proven again.
  unsure(since) { for (const c of COINS) for (let m = Math.max(minuteOf(since), this.cur - BACK); m <= this.cur; m += MIN) { const M = this.store.get(c, m); if (M && !M.done) M.cur = M.live = false; } this.version++; }
  doubt(since) { this.unsure(since); for (const v of this.cov.values()) v.from = this.now(); }

  // Phones can run minutes off; candles must follow the exchange clock. Its replies are stamped up to ~0.3 s early,
  // so only a clearly wrong phone clock is corrected.
  async syncClock() {
    this.syncAt = Date.now() + 60 * SEC;
    try {
      const a = Date.now(), r = await this.rest.call({ type: 'exchangeStatus' }, 2, 0, { ws: true }), b = Date.now();
      if (b - a > 2500 || !r?.time) return;
      push(this.drift, { rtt: b - a, o: r.time - (a + b) / 2 }, 5);
      const o = this.drift.reduce((x, y) => (y.rtt < x.rtt ? y : x)).o, off = Math.abs(o) > 700 ? Math.round(o) : 0;
      if (Math.abs(off - this.off) > 300) { this.startedAt += off - this.off; this.off = off; this.backTo = null; this.lat = []; this.conf = []; this.cur = minuteOf(this.now()); this.version++; }
    } catch { /* tried again in a minute */ }
  }

  onMsg(m, at, size) {
    const d = m.data; at += this.off;
    if (m.channel === 'trades') { if (!d.length) return; const c = d[0].coin, first = !this.primed.has(c); this.primed.add(c); for (const t of d) this.onTrade(t, at, first); this.reach(c, d, first); }
    else if (m.channel === 'userFills') {
      const f = this.followed.get(d.user); if (f) { f.ack = true; if (!d.isSnapshot) { f.bytes += size; f.rel += d.fills.filter((x) => ours.has(x.coin)).length; } }
      for (const x of d.fills) this.onFill(x, d.user, d.isSnapshot ? 'snapshot' : 'stream');
    } else if (m.channel === 'activeAssetCtx') { if (ours.has(d.coin)) this.ctx.set(d.coin, { mark: +d.ctx.markPx, oi: +d.ctx.openInterest, at }); }
    else if (m.channel === 'candle') this.onCandle(d, at, false);
    else if (m.channel === 'subscriptionResponse') {
      const s = d.subscription; if (d.method !== 'subscribe') return;
      if (s.type === 'trades') this.acks.add(s.coin);
      if (s.type === 'userFills') { const f = this.followed.get(s.user); if (f) f.ack = true; }
    } else if (m.channel === 'error' && /more than \d+ total users/i.test(String(d))) { // another device shares this internet address
      const f = [...this.followed].find(([, x]) => !x.ack); if (f) { this.unfollow(f[0]); this.slots = Math.max(0, this.followed.size); }
    }
  }
  // The first message after subscribing repeats the last 30 trades. If it overlaps with what we already have, nothing was
  // missed in between; otherwise our list is only free of holes from its oldest trade on.
  reach(c, d, first) {
    let v = this.cov.get(c); const last = d.reduce((x, t) => Math.max(x, t.time), 0);
    if (first && ours.has(c)) {
      const old = d.reduce((x, t) => Math.min(x, t.time), Infinity); if (!v) this.cov.set(c, (v = { from: old + 1, last: 0, ok: true })); else if (v.last <= old) v.from = old + 1; // the oldest block may be cut off
      v.ok = true; for (let m = Math.max(minuteOf(v.from) + (v.from % MIN ? MIN : 0), this.cur - BACK); m < this.cur; m += MIN) { const M = this.store.at(c, m); if (!M.done) M.live = true; } this.version++;
    }
    if (v) v.last = Math.max(v.last, last);
  }
  sure(c, m) { const v = this.cov.get(c); return !!v?.ok && v.from <= m; }
  onCandle(c, at, closed) {
    if (!ours.has(c.s) || c.i !== '1m') return;
    this.m1.get(c.s).set(c.t, { t: c.t, o: +c.o, h: +c.h, l: +c.l, c: +c.c, n: c.n });
    const M = this.store.at(c.s, c.t); if (M.done || (M.rest && !closed)) return;
    if (M.off !== c.n) { M.off = c.n; M.eq = 0; } M.offAt = at; if (closed) M.rest = true;
  }

  onTrade(t, at, old) {
    if (!ours.has(t.coin)) return;
    const p = this.px.get(t.coin), [b, s] = t.users;
    if (!p || t.time >= p.t) this.px.set(t.coin, { p: +t.px, t: t.time });
    this.store.tick(t.coin, t.time, +t.px); this.onTraders(t.users, t.time);
    if (!old && at - t.time < 15000) push(this.lat, Math.max(0, at - t.time), 60);
    if (t.time < at - BACK) return;
    if (!this.store.add(t.coin, t.time, t.tid, 0)) { this.stats.dup++; return this.remember(t.time, b, s, t.coin); }
    this.stats.trades++; this.remember(t.time, b, s, t.coin);
    this.pending.set(`${t.coin}|${t.time}|${t.tid}`, { c: t.coin, t: t.time, tid: t.tid, u: +t.px * +t.sz, b, s, no: /^0x0+$/.test(t.hash) ? (t.side === 'B' ? b : s) : null, old, added: Date.now(), next: 0, tries: 0, asked: {} });
  }
  remember(t, b, s, c) { const l = this.recent[this.recent.length - 1]; if (l && l.t === t && l.b === b && l.s === s && l.c === c) l.k++; else push(this.recent, { t, b, s, c, k: 1 }, 5000); }

  onFill(f, user, src) {
    if (!ours.has(f.coin) || f.time < this.now() - DAY) return;
    const liq = f.liquidation, st = this.store.state(f.coin, f.time, f.tid), k = `${f.coin}|${f.time}|${f.tid}`, now = this.now();
    if (st === undefined) this.store.add(f.coin, f.time, f.tid, liq?.method === 'backstop' ? 4 : liq ? 2 : 1); // the public trade message will be recognised as the same event
    else if (st === 0 || st === 3) this.store.resolve(f.coin, f.time, f.tid, liq ? 2 : 1);
    const p = this.pending.get(k); this.pending.delete(k);
    if (src !== 'heal' && src !== 'snapshot' && (p ? !p.old : st === undefined && src === 'stream')) { this.stats[src === 'stream' ? 'stream' : 'lookup']++; push(this.conf, Math.max(0, now - f.time), 100); }
    if (!liq) return;
    const buy = f.side === 'B', v = liq.liquidatedUser?.toLowerCase();
    // The liquidated wallet sold => its long was closed. If no wallet is named, the taker is the liquidated side.
    const sold = v ? (v === user.toLowerCase() ? !buy : buy) : f.crossed ? !buy : buy;
    const e = this.store.addLiq({ c: f.coin, t: f.time, tid: f.tid, px: f.px, sz: f.sz, usd6: usd6(f.px, f.sz), s: sold ? 'L' : 'S', u: v || f.hash, m: liq.method, cl: now });
    if (!e) return;
    this.stats.liq++; this.version++; this.onEvent(e);
    if (!v) return; if (now - f.time < 15 * SEC && this.live.up) this.victims.set(v + f.time, Date.now()); // its other trades are waiting in line: they go first
    else if (v !== user.toLowerCase()) this.complete(v, f.time);
  }
  // Older liquidations: ask the liquidated wallet for all of its fills in that block, so the amount is complete.
  complete(v, t) { const k = v + '|' + t; if (this.asked.has(k)) return; if (this.asked.size > 5000) this.asked.clear(); this.asked.add(k); this.todo.set(k, { u: v, a: t, b: t }); }

  // Very active wallets fill their answers with records of other markets: that costs request budget and mobile data.
  learn(u, a, b, n) { if (b - a >= 5 * SEC) this.cost.set(u, Math.round((n * 375 * MIN) / (b - a))); }
  worth(u, v, ms) { return v / (1 + ((this.cost.get(u) || 0) * ms) / MIN / 150000); }
  // Trades that no followed wallet explains are looked up. Each question is chosen at the moment it can be sent: the wallet
  // that explains the most, large trades and fresh liquidations first. Trades from before the connection use a slower lane.
  rank(lane) {
    const now = Date.now(), edge = Math.min(this.cur, minuteOf(this.upAt + this.off)), score = new Map(), wide = 1 + this.pending.size / 10; // under load one question covers a longer stretch
    for (const p of this.pending.values()) {
      const slow = p.old && p.t < edge; if (slow !== lane || now < p.next) continue;
      const f = this.followed.get(p.b)?.ack || this.followed.get(p.s)?.ack, hot = this.victims.has(p.b + p.t) || this.victims.has(p.s + p.t);
      if (!hot && now - p.added < (p.old ? 2000 : f ? Math.max(1500, this.lag) : this.lag)) continue;
      const span = slow ? 2 * MIN : Math.min(2 * MIN, 4 * SEC * wide);
      for (const u of new Set([p.b, p.s])) {
        if (!u || u === p.no || this.busy.has(u)) continue; // some trades (zero hash) are missing from the taker's records
        let s = score.get(u); if (!s) score.set(u, (s = { v: 0, a: Infinity, b: 0, ps: [] }));
        if (s.ps.length && Math.max(s.b, p.t) - Math.min(s.a, p.t) > span) continue;
        s.v += ((1 + Math.min(5, p.u / 5e4)) * (hot && this.victims.has(u + p.t) ? 50 : 1)) / (1 + (p.asked[u] || 0) * 2) * (p.t >= this.cur ? 2 : 1); s.a = Math.min(s.a, p.t); s.b = Math.max(s.b, p.t); s.ps.push(p);
      }
    }
    let best = null, top = 0; for (const x of score) { const v = this.worth(x[0], x[1].v, x[1].b - x[1].a); if (v > top) { top = v; best = x; } } return best;
  }
  classify() {
    if (!this.live.up || this.inflight >= 6) return null; const x = this.rank(false); if (!x) return null;
    const [u, s] = x, end = this.begin(u, s), done = (ok) => { this.inflight--; end(ok); }; this.inflight++; this.stats.lookups++;
    return { body: { type: 'userFillsByTime', user: u, startTime: s.a, endTime: s.b }, weight: 22, per: 20, ws: s.b - s.a < 5 * SEC, res: (f) => { if (s.ps.some((p) => !p.old && p.added > Date.now() - 4000)) this.lag = f.length ? Math.max(120, this.lag * 0.7) : Math.min(3000, this.lag * 2 + 300); this.learn(u, s.a, s.b, f.length); for (const x of f) this.onFill(x, u, 'lookup'); done(true); }, rej: () => done(false) }; // in a rush the exchange's records come later: wait a little longer
  }
  begin(u, s) {
    this.busy.set(u, Date.now() + 15000); for (const p of s.ps) { p.next = Date.now() + 15000; p.asked[u] = (p.asked[u] || 0) + 1; }
    return (ok) => {
      for (const p of s.ps) {
        const k = `${p.c}|${p.t}|${p.tid}`; if (!this.pending.has(k)) continue;
        if (ok) p.tries++; p.next = Date.now() + Math.min(20000, 250 * 2 ** p.tries);
        if (p.tries >= 9) { this.pending.delete(k); this.stats.unresolved++; this.store.resolve(p.c, p.t, p.tid, 3); this.version++; }
      }
      this.busy.set(u, Date.now() + 250);
    };
  }

  // Follow wallets live when that is cheaper than asking for their trades one by one. In quiet hours few are worth
  // their mobile data; the busier the market, the more get followed.
  load() { let n = 0; for (const p of this.pending.values()) if (!p.old) n++; return Math.min(1, Math.max(n / 80, (this.rate || 0) / (0.8 * (this.rest.refill || 1000)), this.rest.tokens < 80 ? 0.6 : 0)); }
  follows(u) { if (!this.followed.has(u) && u !== BACKSTOP) { this.followed.set(u, { at: Date.now(), ack: false, bytes: 0, rel: 0 }); this.live.sub({ type: 'userFills', user: u }); } }
  unfollow(u) { this.followed.delete(u); this.live.unsub({ type: 'userFills', user: u }); }
  pick() {
    const now = Date.now(), t = this.now(); this.pickAt = now + (now - this.upAt < 15 * SEC ? 25 * SEC : 2 * MIN); this.pickedAt = now;
    for (const [u, f] of this.followed) if (now - f.at > 20 * SEC && f.bytes) this.cost.set(u, Math.round(f.bytes / ((now - f.at) / MIN)));
    for (const f of this.followed.values()) { f.at = now; f.bytes = f.rel = 0; }
    const rows = this.recent.filter((r) => r.t > t - 15 * MIN), first = new Map(), n = sum(rows.map((r) => r.k)); for (const r of rows) first.set(r.c, Math.min(first.get(r.c) ?? t, r.t));
    if (n < 20) return;
    let left = rows.map((r) => ({ b: r.b, s: r.s, v: r.k / Math.max(1, (t - first.get(r.c)) / MIN) })); // trades per minute
    const all = sum(left.map((r) => r.v)), worth = 1200 * (1 + 12 * this.load()), best = new Set(); let covered = 0;
    while (best.size < this.slots) {
      const c = new Map(); for (const r of left) for (const u of new Set([r.b, r.s])) c.set(u, (c.get(u) || 0) + r.v);
      let u, g = 0; for (const [a, v] of c) { const gain = v * worth - (this.cost.get(a) ?? v * 1000) + (this.followed.has(a) ? v * 200 : 0); if (v >= 0.25 && gain > g) { g = gain; u = a; } }
      if (!u) break; best.add(u); covered += c.get(u); left = left.filter((r) => r.b !== u && r.s !== u);
    }
    this.coverage = covered / all; best.delete(BACKSTOP);
    for (const u of [...this.followed.keys()]) if (!best.has(u)) this.unfollow(u);
    setTimeout(() => { for (const u of best) if (this.followed.size < this.slots) this.follows(u); }, 400); // the exchange frees a slot first
  }

  tick() {
    const wall = Date.now(), before = this.lastTick, now = this.now(), cur = minuteOf(now); this.lastTick = wall;
    if (wall - before > 5000) { this.doubt(before + this.off); this.auditAt = wall + 2500; this.nextFull = 0; } // suspended page: nothing in between may be called complete
    if (cur > this.cur) { for (let m = Math.max(this.cur, cur - BACK); m < cur; m += MIN) for (const c of COINS) if (this.live.up && (this.sure(c, m) || this.store.get(c, m)?.cur)) this.store.at(c, m).live = true; this.cur = cur; this.auditAt = wall + (cur + MIN - now > 54000 ? 5000 : 1000); }
    if (!this.live.up) return;
    if (wall - this.upAt > 1500) for (const c of this.acks) if (!this.primed.has(c)) { this.primed.add(c); const v = this.cov.get(c); if (v) v.ok = true; else this.cov.set(c, { from: now, last: 0, ok: true }); if (v) v.from = now; } // a market without any trades sends no first message
    for (const c of COINS) {
      const M = this.store.get(c, cur), P = this.store.get(c, cur - MIN);
      for (const X of [M, P]) if (X && !X.done) { if (!this.store.lack(X)) X.short = 0; else X.short ||= wall; } // the exchange counts more trades than we received
      if (!M || M.cur || M.off == null || !this.cov.get(c)?.ok || this.sure(c, cur) || M.offAt < this.upAt + this.off) continue; // opened mid-minute: its running trade count must match ours
      if (M.off !== M.n - M.priv) M.eq = 0; else if (!M.eq) M.eq = wall; else if (!M.n || wall - M.eq > 1200) { M.cur = true; this.version++; }
    }
    for (const [u, t] of this.busy) if (wall > t) this.busy.delete(u); for (const [k, t] of this.victims) if (wall - t > MIN) this.victims.delete(k);
    if (wall > (this.lookAt || 0)) { this.lookAt = wall + 1000; const first = minuteOf(this.startedAt); this.rest.hurry = this.bad().some((M) => M.m >= first); } // trades missing since the page opened are fetched sooner
    this.rest.pump();
    if (wall > (this.auditAt ?? Infinity)) { this.auditAt = null; this.audit().catch(() => { this.auditAt ??= Date.now() + 5000; }); }
    if (wall > (this.backAt || 0)) { this.backAt = wall + 5000; if (minuteOf(now - 3000) > (this.backTo ?? minuteOf(this.startedAt))) this.backstop().catch(() => { /* asked again in 5 s */ }); }
    if (wall > (this.pickAt || 0) || (wall - this.pickedAt > 20 * SEC && this.load() > 0.7)) this.pick();
    if (wall > (this.syncAt || 0)) this.syncClock();
    if (wall > (this.rateAt || 0)) { this.rate = this.rest.spent; this.rest.spent = 0; this.rateAt = wall + MIN; }
  }

  // Completeness proof: per asset and minute, our trades must equal the number of trades in the exchange's own candle.
  async audit() {
    if (this.auditing) { this.auditAt ??= Date.now() + 500; return; } this.auditing = true;
    try {
      const wall = Date.now(), full = wall > (this.nextFull || 0), now = this.now(), cur = minuteOf(now), from = cur - BACK; if (full) this.nextFull = wall + 5 * MIN;
      await Promise.all(COINS.map(async (c) => {
        let a = null, odd = !this.sure(c, cur) && !this.store.get(c, cur)?.cur;
        for (let m = from; m < cur; m += MIN) { const M = this.store.get(c, m); if (M?.done || M?.rest) continue; a ??= m; if (!M?.live || (M.off ?? 0) !== M.n - M.priv) odd = true; }
        if (!odd && !(full && a != null)) return;
        a ??= cur; const r = await this.rest.call({ type: 'candleSnapshot', req: { coin: c, interval: '1m', startTime: a, endTime: cur + MIN - 1 } }, 21 + Math.ceil((cur - a) / MIN / 60), 0, { per: 60, ws: true, first: true });
        for (const x of r) this.onCandle(x, now, x.t < minuteOf(now - 3000));
      }));
      this.settle(); this.version++; this.idle = [0, 0];
    } finally { this.auditing = false; }
  }
  // Positions handed over to the exchange's backstop are not in the public trade count, so a lost one would go unnoticed.
  // After every minute the backstop's own records are read as well; only then can the minute count as proven.
  async backstop() {
    const end = minuteOf(this.now() - 3000), from = this.backTo ?? minuteOf(this.startedAt); if (this.backBusy || end <= from) return; this.backBusy = true;
    try {
      const a = from - 2 * MIN, f = await this.rest.call({ type: 'userFillsByTime', user: BACKSTOP, startTime: a, endTime: end - 1 }, 22, 0, { per: 20, first: true });
      for (const x of f) this.onFill(x, BACKSTOP, 'heal');
      this.backTo = f.length < 2000 ? end : Math.max(from, minuteOf(f.reduce((m, x) => Math.max(m, x.time), 0))); // at most 2000 records per answer
      this.settle(); this.version++;
    } finally { this.backBusy = false; }
  }
  settle() { const cur = minuteOf(this.now()), first = minuteOf(this.startedAt), to = this.backTo ?? first; for (const M of this.store.mins.values()) if (!M.done && M.rest && M.m < cur && (M.m < first || M.m < to) && !M.open && !M.bad && !this.store.lack(M)) this.store.finish(M); }
  bad() { const cur = minuteOf(this.now()), out = []; for (const M of this.store.mins.values()) if (!M.done && M.rest && M.m < cur && M.m >= cur - BACK && this.store.lack(M)) out.push(M); return out; }

  // Backfill: ask the wallets most likely to have taken part for their records of incomplete minutes. Minutes since the
  // page opened come first, then those in which the price ran furthest, because that is where liquidations happen.
  // What stays incomplete stays marked.
  background() {
    if (!this.running || !this.live.up || this.healing >= 3) return null;
    // 1. holes since the page opened  2. full amounts of older liquidations  3. trades just before the page opened  4. older minutes and older trades in turn
    let j = this.nextHeal(true), k = null, slow = null;
    if (!j && this.todo.size) { [[k, j]] = this.todo; this.todo.delete(k); }
    if (!j) { slow = this.rank(true); if (!(slow?.[1].b > this.startedAt - 5 * MIN) && ((this.turn = !this.turn) || !slow)) { j = this.nextHeal(false); if (j) slow = null; } if (!j && !slow) return null; }
    const end = slow && this.begin(slow[0], slow[1]), keys = []; if (slow) j = { u: slow[0], a: slow[1].a, b: slow[1].b }; else if (!k) for (let m = j.a; m < j.b; m += MIN) { keys.push(j.u + '|' + m); this.taken.add(j.u + '|' + m); }
    const done = (ok) => { this.healing--; keys.forEach((x) => this.taken.delete(x)); end?.(ok); }; this.healing++; this.stats.lookups++;
    return { body: { type: 'userFillsByTime', user: j.u, startTime: j.a, endTime: j.b }, weight: 26, per: 20, ws: j.b - j.a < 5 * SEC,
      res: (f) => { keys.forEach((x) => this.healed.add(x)); this.healLeft -= 300 + f.length * 375; this.learn(j.u, j.a, j.b, f.length); for (const x of f) this.onFill(x, j.u, 'heal'); done(true); this.settle(); this.version++; }, rej: () => { done(false); if (k) this.asked.delete(k); } };
  }
  nextHeal(session) {
    const wall = Date.now(), jobs = new Map(); let best = null, top = 0; if (this.healLeft <= 0 || wall < this.idle[+session]) return null; if (this.healed.size > 20000) this.healed.clear();
    if (!(wall < this.shareAt)) { this.shareAt = wall + 20 * SEC; this.share = this.shares(); }
    for (const M of this.bad()) { if (session && M.m < minuteOf(this.startedAt)) continue; const v = this.store.lack(M) * (session ? 1 : this.stress(M.c, M.m)); for (const [u, x] of this.share[idx.get(M.c)]) { const k = u + '|' + M.m; if (this.taken.has(k) || this.healed.has(k)) continue; const y = (jobs.get(k) || 0) + this.worth(u, v * x, MIN); jobs.set(k, y); if (y > top) { top = y; best = k; } } }
    if (!best) { this.idle[+session] = wall + 1000; return null; } const [u, m] = best.split('|'), at = +m; let a = at, b = at;
    while (b - a < 2 * MIN && jobs.has(u + '|' + (b + MIN))) b += MIN; while (b - a < 2 * MIN && jobs.has(u + '|' + (a - MIN))) a -= MIN; return { u, a, b: b + MIN - 1 };
  }
  // Per asset: the 14 busiest wallets with their share of the trades seen in the last hour
  shares() {
    const count = COINS.map(() => new Map()); for (const r of this.recent) for (const u of [r.b, r.s]) { const c = count[idx.get(r.c)]; c.set(u, (c.get(u) || 0) + r.k); }
    return count.map((c) => { const n = sum([...c.values()]) / 2 || 1; return [...c].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([u, x]) => [u, x / n]); });
  }
  // How far the price ran in a minute, and beyond the 15 minutes before it
  stress(c, m) {
    const B = this.m1.get(c), x = B.get(m); if (!x) return 0.5; let lo = Infinity, hi = 0, w = 0, k = 0;
    for (let i = 1; i <= 15; i++) { const y = B.get(m - i * MIN); if (y) { lo = Math.min(lo, y.l); hi = Math.max(hi, y.h); w += y.h - y.l; k++; } }
    const u = k ? w / k || x.c * 1e-5 : x.c * 1e-4; return 0.2 + (x.h - x.l + (k ? 2 * (Math.max(0, lo - x.l) + Math.max(0, x.h - hi)) : 0)) / u;
  }

  // What is missing, unknown or unverified in a period. Anything not proven is reported, never assumed.
  cover(coin, from, to) {
    const now = this.now(), cur = minuteOf(now), r = { missing: 0, unknown: false, pending: 0 };
    for (const c of coin ? [coin] : COINS) for (let m = minuteOf(from); m < to && m <= cur; m += MIN) {
      const M = this.store.get(c, m); if (M?.done) continue;
      if (M?.bad) r.missing += M.bad;
      const short = M?.short && Date.now() - M.short > 2000 ? this.store.lack(M) : 0;
      if (m === cur) { if (short) r.missing += short; else if (!this.sure(c, cur) && !(M?.cur && this.live.up)) r.unknown = true; }
      else if (M?.rest) r.missing += this.store.lack(M);
      else if (short) r.missing += short;
      else if (!M?.live) r.unknown = true;
    }
    const open = to > now, wall = Date.now(); // in the running window, trades that arrived a moment ago are simply the normal delay
    for (const p of this.pending.values()) if ((!coin || p.c === coin) && p.t >= from && p.t < to && (!open || wall - p.added > 2000)) r.pending++;
    return r;
  }
  // Minutes to mark on the chart: [start, missing trades], 0 = amount not known
  gaps(coin, from) {
    const cur = minuteOf(this.now()), out = [];
    for (let m = Math.max(minuteOf(from), cur - 250 * MIN); m <= cur; m += MIN) { const r = this.cover(coin, m, m + MIN); if (r.missing || r.unknown) out.push([m, r.missing]); }
    return out;
  }
  // Newest bars of a window, built from the exchange's 1-minute candles (or from trades below one minute)
  bars(coin, w, off, base = [], cut = 0) {
    if (w < MIN) return this.store.series(coin, w, off);
    const out = new Map(base.map((b) => [b.t, { ...b }]));
    for (const x of [...this.m1.get(coin).values()].filter((x) => x.t >= cut && x.n !== 0).sort((a, b) => a.t - b.t)) {
      const k = windowStart(x.t, w, off), b = out.get(k);
      if (!b) out.set(k, { t: k, o: x.o, h: x.h, l: x.l, c: x.c }); else { b.h = Math.max(b.h, x.h); b.l = Math.min(b.l, x.l); b.c = x.c; }
    }
    return [...out.values()].sort((a, b) => a.t - b.t);
  }
  connected(coin) { return this.live.up && Date.now() - this.live.lastMsg < 6000 && (coin ? this.acks.has(coin) : this.acks.size === COINS.length); }
  status() { return { up: this.connected(), lastMsg: this.live.lastMsg && this.live.lastMsg + this.off, lat: median(this.lat), conf: median(this.conf), pending: this.pending.size, bytes: this.live.bytes + this.rest.bytes }; }
  prune() { const now = this.now(); this.store.prune(now); for (const B of this.m1.values()) for (const t of B.keys()) if (t < now - 260 * MIN) B.delete(t); while (this.recent.length && this.recent[0].t < now - 60 * MIN) this.recent.shift(); }
}
