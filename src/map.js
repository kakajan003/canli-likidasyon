import { COINS, MIN, HOUR } from './shared.js';
const idx = new Map(COINS.map((c, i) => [c, i])), STALE = 2 * HOUR;

// Pending-liquidation map: real liquidation prices of open positions, straight from the exchange.
// The exchange has no public list of all positions, so known wallets are asked one by one, only while the map is
// on screen, and the share of open interest they cover is always shown.
export class LiqMap {
  constructor(engine, seeds, saved = []) {
    this.e = engine; this.w = new Map(seeds.map((a, i) => [a, { seen: 0, at: 0, p: [], r: i }])); this.on = false; this.version = 0;
    for (const [a, at, p] of saved) this.w.set(a, { ...this.w.get(a), seen: 0, at, p });
    engine.onTraders = (users, t) => { for (const u of users) { const x = this.w.get(u); if (x) x.seen = Math.max(x.seen, t); else this.w.set(u, { seen: t, at: 0, p: [] }); } };
  }
  show(on) { if (on === this.on) return; this.on = on; if (on) { if (!this.busy) this.run(); } else this.e.rest.clear(2); }
  next(n) {
    const now = this.e.now(), q = [];
    for (const [a, x] of this.w) {
      if (x.wait > now) continue;
      const age = now - x.at, moved = x.seen > x.at;
      const s = !x.at ? (x.r !== undefined ? 3e6 - x.r : 2e6 + x.seen / 1e7) : x.p.length && moved && age > MIN ? 2.5e6 : x.p.length && age > 15 * MIN ? 1e6 + age / 1e6 : !x.p.length && moved && age > 10 * MIN ? 5e5 : 0;
      if (s) q.push([s, a]);
    }
    this.left = q.length; return q.sort((x, y) => y[0] - x[0]).slice(0, n).map((x) => x[1]);
  }
  async run() {
    this.busy = true;
    while (this.on) {
      const list = this.e.live.up ? this.next(4) : [];
      if (!list.length) { await new Promise((r) => setTimeout(r, 1000)); continue; }
      await Promise.all(list.map((a) => this.one(a)));
    }
    this.busy = false;
  }
  async one(a) {
    const x = this.w.get(a);
    try {
      const s = await this.e.rest.call({ type: 'clearinghouseState', user: a, dex: 'xyz' }, 2, 2, { ws: true });
      x.p = s.assetPositions.map((q) => q.position).filter((p) => idx.has(p.coin) && +p.szi).map((p) => [idx.get(p.coin), +p.szi, p.liquidationPx == null ? 0 : +p.liquidationPx]);
      x.at = this.e.now(); this.version++;
    } catch { x.wait = this.e.now() + 20000; }
  }
  // Bins of 0.25 % around the current price: [index, long USD, short USD], valued at the liquidation price
  view(coin) {
    const c = this.e.ctx.get(coin); if (!c) return null;
    const i = idx.get(coin), bins = new Map(), since = this.e.now() - STALE; let L = 0, S = 0, last = 0, n = 0, noLiq = 0;
    for (const x of this.w.values()) if (x.at > since) for (const [k, szi, liq] of x.p) {
      if (k !== i) continue; n++; last = Math.max(last, x.at); if (szi > 0) L += szi; else S -= szi;
      if (!liq) { noLiq++; continue; }
      const b = Math.floor((liq / c.mark - 1) / 0.0025); if (b < -120 || b >= 120) continue;
      const o = bins.get(b) || [b, 0, 0]; o[szi > 0 ? 1 : 2] += Math.abs(szi) * liq; bins.set(b, o);
    }
    return { mark: c.mark, bins: [...bins.values()], covL: c.oi ? Math.min(1, L / c.oi) : 0, covS: c.oi ? Math.min(1, S / c.oi) : 0, n, noLiq, last };
  }
  prune() { const now = this.e.now(); for (const [a, x] of this.w) if (x.r === undefined && !x.p.length && x.seen < now - 6 * HOUR) this.w.delete(a); if (this.w.size > 6000) for (const [a, x] of this.w) { if (x.r === undefined && !x.p.length) this.w.delete(a); if (this.w.size <= 5000) break; } }
  save() { const since = this.e.now() - STALE; return [...this.w].filter(([, x]) => x.p.length && x.at > since).slice(-1500).map(([a, x]) => [a, x.at, x.p]); }
}
