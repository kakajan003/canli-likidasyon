import { COINS, MIN, HOUR, DAY, minuteOf, windowStart } from './shared.js';
const BAR = 3000, KEEP = 250 * MIN;

// Everything the page knows, kept per asset and minute so completeness can be proven.
// Trade states: 0 = not verified yet, 1 = normal trade, 2 = liquidation, 3 = could not be verified,
// 4 = liquidation known only from a wallet's own records (never seen in the public trade feed).
export class Store {
  constructor() { this.mins = new Map(); this.fills = new Map(); this.events = new Map(); this.bars = new Map(COINS.map((c) => [c, new Map()])); this.dirty = false; }
  get(coin, m) { return this.mins.get(coin + m); }
  at(coin, m) {
    const k = coin + m; let M = this.mins.get(k);
    if (!M) this.mins.set(k, (M = { c: coin, m, seen: new Map(), n: 0, priv: 0, open: 0, bad: 0, off: null, offAt: 0, rest: false, live: false, done: false }));
    return M;
  }
  // Returns false when this exact exchange event is already known: it is never counted twice.
  add(coin, t, tid, st) {
    const M = this.at(coin, minuteOf(t)), k = t + '|' + tid; if (!M.seen) return false; // long proven complete
    const old = M.seen.get(k); if (old !== undefined) { if (old === 4 && st !== 4) { M.seen.set(k, 2); M.priv--; } return false; }
    if (M.done && st !== 4) M.done = M.rest = false; // arrived after the minute was proven: added, and the minute is checked again
    M.seen.set(k, st); M.n++; if (st === 0) M.open++; if (st === 4) M.priv++;
    return true;
  }
  state(coin, t, tid) { const M = this.get(coin, minuteOf(t)); return !M ? undefined : M.seen ? M.seen.get(t + '|' + tid) : 1; }
  resolve(coin, t, tid, st) {
    const M = this.get(coin, minuteOf(t)), k = t + '|' + tid; if (!M || M.done || !M.seen.has(k)) return;
    const old = M.seen.get(k); if (old === 0) M.open--; if (old === 3) M.bad--; if (st === 3) M.bad++; M.seen.set(k, st);
  }
  // Trades the exchange counted in this minute that we have not seen
  lack(M) { return M.off == null ? 0 : Math.max(0, M.off - (M.n - M.priv)); }
  finish(M) { M.done = true; M.open = M.bad = 0; this.dirty = true; }

  // One liquidation = all fills of one wallet, asset and side in the same block.
  addLiq(f) {
    const key = f.c + f.t + '|' + f.tid; if (this.fills.has(key)) return null;
    this.fills.set(key, f); this.dirty = true;
    const id = `${f.c}|${f.t}|${f.u}|${f.s}`, px = +f.px; let e = this.events.get(id);
    if (!e) this.events.set(id, (e = { id, c: f.c, s: f.s, t: f.t, u: f.u, m: f.m, usd6: 0, sz: 0, lo: px, hi: px, n: 0, cl: 0 }));
    e.usd6 += f.usd6; e.sz += +f.sz; e.n++; e.lo = Math.min(e.lo, px); e.hi = Math.max(e.hi, px); e.cl = Math.max(e.cl, f.cl);
    return e;
  }

  tick(coin, t, px) {
    const B = this.bars.get(coin), k = Math.floor(t / BAR) * BAR, b = B.get(k);
    if (!b) return void B.set(k, { t: k, o: px, h: px, l: px, c: px, a: t, z: t });
    if (px > b.h) b.h = px; if (px < b.l) b.l = px; if (t < b.a) { b.a = t; b.o = px; } if (t >= b.z) { b.z = t; b.c = px; }
  }
  series(coin, w, off, from = 0) {
    const out = new Map();
    for (const b of [...this.bars.get(coin).values()].filter((x) => x.t >= from).sort((x, y) => x.t - y.t)) {
      const k = windowStart(b.t, w, off), o = out.get(k);
      if (!o) out.set(k, { t: k, o: b.o, h: b.h, l: b.l, c: b.c }); else { o.h = Math.max(o.h, b.h); o.l = Math.min(o.l, b.l); o.c = b.c; }
    }
    return [...out.values()];
  }

  prune(now) {
    for (const [k, M] of this.mins) if (M.m < now - DAY - HOUR || (!M.done && M.m < now - KEEP - 10 * MIN)) this.mins.delete(k); else if (M.done && M.m < now - 15 * MIN) M.seen = null;
    for (const [k, f] of this.fills) if (f.t < now - DAY) this.fills.delete(k);
    for (const [k, e] of this.events) if (e.t < now - DAY) this.events.delete(k);
    for (const B of this.bars.values()) for (const k of B.keys()) if (k < now - 160 * MIN) B.delete(k);
  }
  // Kept on the device: liquidations, minutes proven complete, and the last few minutes in full.
  save(now) {
    const i = (c) => COINS.indexOf(c), done = COINS.map(() => []), open = [];
    for (const M of [...this.mins.values()].sort((a, b) => a.m - b.m)) {
      if (M.done) { const d = done[i(M.c)], z = d[d.length - 1], m = M.m / MIN; if (z && z[1] === m) z[1]++; else d.push([m, m + 1]); }
      else if (M.m > now - 12 * MIN) open.push([i(M.c), M.m, [...M.seen].filter(([, st]) => st === 1 || st === 2 || st === 4).map(([k, st]) => k + '|' + st)]);
    }
    const fills = [...this.fills.values()].filter((f) => f.t > now - DAY).sort((a, b) => a.t - b.t).slice(-15000).map((f) => [i(f.c), f.t, f.tid, f.px, f.sz, f.usd6, f.s, f.u, f.m, f.cl]);
    return { at: now, done, open, fills };
  }
  load(o, now) {
    o.done.forEach((d, i) => { for (const [a, b] of d) for (let m = a; m < b; m++) if (m * MIN > now - DAY) Object.assign(this.at(COINS[i], m * MIN), { done: true, seen: null }); });
    for (const [i, m, list] of o.open) if (m > now - KEEP) for (const x of list) { const [t, tid, st] = x.split('|').map(Number); this.add(COINS[i], t, tid, st); }
    for (const [i, t, tid, px, sz, usd6, s, u, m, cl] of o.fills) if (t > now - DAY && COINS[i]) { const c = COINS[i]; if (t > now - KEEP) this.add(c, t, tid, 2); this.addLiq({ c, t, tid, px, sz, usd6, s, u, m, cl }); }
    this.dirty = false;
  }
}
