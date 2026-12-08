// Corners and cards over/under prices (for scripts/sm/statsval.js), taken from the same /odds pages
// that scripts/af/odds.js already downloads, so no extra API calls.
// Markets: "Corners Over Under" (total corners) and "Cards Over/Under" (total cards), .5 lines only.
// Per fixture and line it keeps the first and the latest snapshot:
//   O / U: [best price, bookmaker id, bookmakers quoting it, bet365 price]
//   cf: margin-free chance of OVER (median over bookmakers quoting both sides)
//   pf: Pinnacle's margin-free chance of OVER (when Pinnacle quotes both sides)
const BETS = { cornersoverunder: 'C', cardsoverunder: 'K' };
const norm = s => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const r4 = x => Math.round(x * 1e4) / 1e4;
const median = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

function record(item, f, store, tm, seenNames) {
  const lines = {};
  for (const b of item.bookmakers || []) {
    for (const bet of b.bets || []) {
      const nm = norm(bet.name);
      if (seenNames && /corner|card/.test(nm)) seenNames[`${bet.id}:${bet.name}`] = (seenNames[`${bet.id}:${bet.name}`] || 0) + 1;
      const s = BETS[nm];
      if (!s) continue;
      for (const v of bet.values || []) {
        const m = /^(Over|Under)\s+(\d+\.5)$/i.exec(String(v.value).trim());
        const odd = Number(v.odd);
        if (!m || !(odd > 1)) continue;
        const L = lines[`${s}${m[2]}`] = lines[`${s}${m[2]}`] || { O: {}, U: {} };
        L[m[1][0].toUpperCase()][b.id] = odd;
      }
    }
  }
  if (!Object.keys(lines).length) return false;
  const rec = store[f.id] = store[f.id] || { id: f.id, lg: f.lg, ts: f.ts, hn: f.hn, an: f.an, h: f.h, a: f.a, l: {} };
  Object.assign(rec, { ts: f.ts, at: tm });
  if (f.ref) rec.ref = f.ref;
  for (const [key, q] of Object.entries(lines)) {
    const side = o => {
      const ids = Object.keys(o);
      if (!ids.length) return null;
      const best = ids.reduce((x, y) => (o[y] > o[x] ? y : x));
      return [o[best], Number(best), ids.length, o[8] || null];
    };
    const both = Object.keys(q.O).filter(id => q.U[id]);
    const fair = id => (1 / q.O[id]) / (1 / q.O[id] + 1 / q.U[id]);
    const snap = { t: tm, O: side(q.O), U: side(q.U), cf: both.length ? r4(median(both.map(fair))) : null, pf: q.O[4] && q.U[4] ? r4(fair(4)) : null };
    const e = rec.l[key] = rec.l[key] || {};
    if (!e.f) e.f = snap;
    e.l = snap;
  }
  return true;
}

module.exports = { record };
