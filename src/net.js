import { MIN } from './shared.js';
const WS_URL = 'wss://api.hyperliquid.xyz/ws', API_URL = 'https://api.hyperliquid.xyz/info', PING = { method: 'ping' };
const err = (msg, more) => Object.assign(new Error(msg), more);

// One live connection to the exchange: subscriptions, quick questions, stale detection, reconnect.
export class Live {
  constructor() {
    Object.assign(this, { subs: new Map(), waiting: new Map(), id: 0, bytes: 0, wanted: false, ws: null, up: false, upSince: 0, downSince: 0, lastMsg: 0, tries: 0, connects: 0, grace: 0, lastTick: Date.now() });
    this.onMsg = this.onUp = this.onDown = this.onGap = () => {};
    setInterval(() => this.tick(), 2500).unref?.();
  }
  start() { if (this.wanted) return; this.wanted = true; this.tries = 0; this.connect(); }
  stop() { this.wanted = false; clearTimeout(this.timer); this.drop(false); }
  send(o) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(o)); }
  sub(s) { const k = JSON.stringify(s); if (this.subs.has(k)) return; this.subs.set(k, s); if (this.up) this.send({ method: 'subscribe', subscription: s }); }
  unsub(s) { if (this.subs.delete(JSON.stringify(s)) && this.up) this.send({ method: 'unsubscribe', subscription: s }); }

  connect() {
    clearTimeout(this.timer);
    if (!this.wanted || this.ws) return;
    let ws; try { ws = new WebSocket(WS_URL); } catch { return this.retry(); }
    this.ws = ws;
    const slow = setTimeout(() => { if (this.ws === ws && !this.up) this.drop(true); }, 10000);
    ws.onopen = () => {
      clearTimeout(slow); if (this.ws !== ws) return ws.close();
      this.up = true; this.upSince = this.lastMsg = Date.now(); this.connects++;
      for (const s of this.subs.values()) this.send({ method: 'subscribe', subscription: s });
      this.onUp();
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      const before = this.lastMsg; this.lastMsg = Date.now(); this.bytes += e.data.length;
      if (this.lastMsg - before > 5000) this.onGap(before); // pings are answered within a second: after a longer silence nothing may be assumed
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.channel === 'post') { const w = this.waiting.get(m.data.id); this.waiting.delete(m.data.id); w?.res(m.data.response); } else if (m.channel !== 'pong') this.onMsg(m, this.lastMsg, e.data.length);
    };
    ws.onclose = ws.onerror = () => { clearTimeout(slow); if (this.ws === ws) this.drop(true); };
  }
  retry() { const d = Math.min(4000, 300 * 2 ** this.tries++) * (0.8 + Math.random() * 0.4); clearTimeout(this.timer); this.timer = setTimeout(() => this.connect(), d); }
  drop(again) {
    const ws = this.ws, was = this.up; this.ws = null; this.up = false;
    try { ws?.close(); } catch { /* already closed */ }
    for (const w of this.waiting.values()) w.rej(err('closed')); this.waiting.clear();
    if (was) { this.downSince = this.lastMsg; this.onDown(); }
    if (again && this.wanted) this.retry();
  }
  tick() {
    const now = Date.now(), slept = now - this.lastTick > 8000; this.lastTick = now;
    if (!this.wanted || !this.up) return;
    if (slept) { this.grace = now + 3000; return this.send(PING); } // page was suspended: let queued messages arrive first
    if (now - this.lastMsg > 9000 && now > this.grace) return this.drop(true);
    if (now - this.upSince > 5000) this.tries = 0;
    if (now - this.lastMsg > 2000) this.send(PING);
  }
  // Called when the page becomes visible or the network returns.
  wake() {
    if (!this.wanted) return;
    const fresh = () => { if (this.ws) this.drop(false); this.tries = 0; this.connect(); }, age = Date.now() - this.lastMsg;
    if (!this.ws || (this.up && age > 30000)) fresh();
    else if (this.up && age > 4000) { this.send(PING); setTimeout(() => { if (this.wanted && this.up && Date.now() - this.lastMsg > 4000) fresh(); }, 2000); }
  }
  // Ask the exchange a question over the open connection (no extra round trip).
  post(payload, ms = 6000) {
    if (!this.up) return Promise.reject(err('down'));
    return new Promise((res, rej) => {
      const id = ++this.id, t = setTimeout(() => { this.waiting.delete(id); rej(err('timeout')); }, ms);
      this.waiting.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
      this.send({ method: 'post', id, request: { type: 'info', payload } });
    });
  }
}

// Questions share one request budget. prio 0 = verify trades, 1 = completeness checks and backfill, 2 = liquidation map.
export class Rest {
  // before: tokens left when the page was last open, because the exchange still remembers those requests
  constructor(live, before) { Object.assign(this, { live, tokens: before ? Math.min(600, Math.max(0, before.tokens) + Math.max(0, Date.now() - before.at) / 100) : 600, at: Date.now(), born: Date.now(), refill: before?.refill || 1000, ran: [0, 0, 0], q: [[], [], []], busy: 0, pausedUntil: 0, back: 2000, limited: 0, bytes: 0, fails: 0, spent: 0 }); }
  call(body, weight, prio, opt = {}) { return new Promise((res, rej) => { const j = { body, weight, prio, res, rej, tries: 0, ...opt }; if (opt.first) this.q[prio].unshift(j); else this.q[prio].push(j); this.pump(); }); }
  clear(prio) { for (const j of this.q[prio].splice(0)) j.rej(err('cancelled')); }
  pump() {
    clearTimeout(this.timer); const now = Date.now(), young = now - this.born < MIN; // the exchange allows 1200 per minute and address
    const past = Math.max(0, now - this.at) / MIN; this.at = Math.max(now, this.at); this.refill = Math.min(1000, this.refill + past * 60);
    const rate = Math.min(young ? 500 : 1000, this.refill); this.tokens = Math.min(young ? 600 : 200, this.tokens + past * rate); // never more than 1200 within a minute
    if (now >= this.pausedUntil) {
      // Trade lookups and repairs are not queued: "pull" picks the most useful one at the moment it can be sent.
      const go = (p, floor) => { if (this.busy >= 8 || this.tokens - (this.q[p][0]?.weight ?? [22, 26, 2][p]) < floor) return false; const j = this.q[p].shift() || this.next(p); if (j) this.run(j); return !!j; };
      const wait = (p) => { if (p === 1 && !this.q[1].length) { const j = this.next(1); if (j) this.q[1].push(j); } return this.q[p].length; };
      const due = (p, ms) => now - this.ran[p] > ms && wait(p) && !go(p, 0); // in a busy market the lower priorities still get a regular turn
      if (!due(1, this.hurry ? 5000 : 1e7 / rate) && !due(2, 2.5e5 / rate)) { while (go(0, 0)); while (go(1, 100)); while (go(2, 60)); }
    }
    if (this.q.some((x) => x.length)) this.timer = setTimeout(() => this.pump(), Math.max(80, this.pausedUntil - now));
  }
  next(p) { const j = p < 2 && this.pull?.(p); return j ? { prio: p, tries: 0, ...j } : null; }
  async run(j) {
    this.busy++; this.tokens -= j.weight; this.spent += j.weight; this.ran[j.prio] = Date.now();
    try {
      const d = await (j.ws && !j.tries && this.live.up ? this.viaSocket(j) : this.viaFetch(j));
      if (Date.now() > this.pausedUntil + 5000) this.back = 2000; this.fails = 0;
      if (j.per && Array.isArray(d)) { const real = 20 + d.length / j.per; this.tokens += j.weight - real; this.spent += real - j.weight; } // settle the estimate
      j.res(d);
    } catch (e) {
      this.fails++; this.lastError = e.message;
      if (e.limited) { // too many requests, perhaps from other devices on the same connection: pause, then ask less often and speed up slowly
        const now = Date.now(); this.limited++;
        if (now >= this.pausedUntil) { // questions that were already under way are refused together: that counts once
          this.pausedUntil = now + this.back; this.back = Math.min(16000, this.back * 2); this.tokens = Math.min(this.tokens, 0); this.at = this.pausedUntil;
          if (now > (this.cutAt || 0) + 20000) { this.cutAt = now; this.refill = Math.max(500, this.refill * 0.85); }
        }
      }
      if (++j.tries < 4 && !e.fatal) setTimeout(() => { this.q[j.prio].unshift(j); this.pump(); }, 400 * j.tries); else j.rej(e);
    } finally { this.busy--; this.pump(); }
  }
  async viaSocket(j) {
    const r = await this.live.post(j.body);
    if (r?.type === 'error') throw err(String(r.payload), { limited: /429|rate|limit|too many/i.test(String(r.payload)) });
    return r.payload.data;
  }
  async viaFetch(j) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 15000); let r, text;
    try { r = await fetch(API_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(j.body), signal: ctl.signal, cache: 'no-store', credentials: 'omit' }); text = await r.text(); } catch (e) {
      throw err(e.name === 'AbortError' ? 'timeout' : 'network', { limited: e.name !== 'AbortError' && this.live.up }); // a refusal without CORS headers looks like a network error
    } finally { clearTimeout(t); }
    this.bytes += text.length;
    if (r.status === 429) throw err('429', { limited: true });
    if (r.status !== 200) throw err('HTTP ' + r.status, { fatal: r.status >= 400 && r.status < 500 });
    return JSON.parse(text);
  }
}
