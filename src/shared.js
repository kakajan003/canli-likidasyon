// Shared by the page and the tests, so every total comes from the same code.
export const SEC = 1000, MIN = 60000, HOUR = 3600000, DAY = 86400000;
export const COINS = ['xyz:CL', 'xyz:SILVER', 'xyz:GOLD', 'xyz:BRENTOIL', 'xyz:AAPL', 'xyz:TSLA', 'xyz:EUR'];
export const WINDOWS = [3, 15, 30, 60, 180, 300, 1800, 3600, 7200].map((s) => s * SEC);
// Fixed offsets in minutes, never adjusted for daylight saving. The first one is the default.
export const ZONES = [60, -300, 0, 180, 330, 480];

export const minuteOf = (t) => Math.floor(t / MIN) * MIN;
// Windows follow the clock of the chosen time zone (matters for 1 h in half-hour zones and for 2 h).
export const windowStart = (t, w, off = HOUR) => Math.floor((t + off) / w) * w - off;
export const fmtTime = (t, off = HOUR) => new Date(t + off).toISOString().slice(11, 19);
export function zoneName(min) {
  const a = Math.abs(min), m = a % 60;
  return 'UTC' + (min < 0 ? '−' : '+') + Math.floor(a / 60) + (m ? ':' + String(m).padStart(2, '0') : '');
}

// Exact price x size in micro-dollars (integers), so sums never pick up rounding errors.
export function usd6(px, sz) {
  const p = (s) => { const [a, b = ''] = String(s).split('.'); return [BigInt(a + b), b.length]; };
  const [x, dx] = p(px), [y, dy] = p(sz), d = dx + dy, v = x * y;
  if (d <= 6) return Number(v * 10n ** BigInt(6 - d));
  const q = 10n ** BigInt(d - 6);
  return Number((v + q / 2n) / q);
}

// "late" = something was added after the window closed on this screen (it was already open at that moment)
export function totals(events, { coin, from, to, min = 0, since = 0 }) {
  const r = { long6: 0, short6: 0, n: 0, late: false };
  for (const e of events) {
    if ((coin && e.c !== coin) || e.t < from || e.t >= to || e.usd6 < min * 1e6) continue;
    if (e.s === 'L') r.long6 += e.usd6; else r.short6 += e.usd6;
    r.n++;
    if (e.cl >= to && to > since) r.late = true;
  }
  return r;
}

// What may be claimed about a window. The order matters: "none" is only said when it is proven.
export function windowState({ connected, n, missing, unknown, pending }) {
  if (!connected) return 'down';
  if (n > 0) return 'data';
  if (missing || unknown) return 'gap';
  if (pending) return 'verifying';
  return 'none';
}
