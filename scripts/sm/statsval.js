// "Stats value" — corners and cards over/under picks (paper only; started 8 Dec 2026).
// Idea from predictstats.com (recent-match frequency vs the bookmaker's price), made stricter:
// a backtest on 20,400 matches (17 leagues, 2022–25, see claude/corners-cards-test-2026-12-08.md)
// showed raw "last 25 matches" frequency overstates likely outcomes and adds nothing beyond simple
// averages, so the chance here comes from the averages model that did best in that test:
//   corners: expected total = (home corners for + away corners against)/2 + (away for + home against)/2
//            over each team's last 25 matches, plus the league's share of matches over the line
//   cards:   the same with cards (yellow + red), plus the referee's average (8+ matches) when known
// turned into a chance per line by logistic weights fitted on the 2022–25 data (COEF below).
// A pick needs: the best price 1.60–2.30 at 3+ bookmakers, our chance x price ≥ 1.05, and our
// chance no more than 15 points away from the market's own margin-free chance (a bigger gap usually
// means the market knows something: line-ups, referee, team news). One pick per match, max 10 a day.
// Daily treble: at the first run after 06:00 Bucharest, the 3 best picks of the day (prices
// 1.70–1.90 first), like predictstats' free picks. Judged by paper profit and by beating the later
// price (odds taken x later margin-free chance − 1). Not sent to Telegram until it proves itself.
const S = require('./smlib');

const COEF = { // [intercept, logit(Poisson chance), logit(league share), logit(referee Poisson chance), referee unknown]
  'C7.5': [0.2148, 0.5949, 0.1384], 'C8.5': [0.0642, 0.5827, 0.2084], 'C9.5': [-0.0048, 0.5608, 0.2106],
  'C10.5': [-0.08, 0.6312, 0.1633], 'C11.5': [-0.1632, 0.6323, 0.155], 'C12.5': [-0.2325, 0.6624, 0.1288],
  'K2.5': [0.2283, 0.6425, -0.1666, 0.3043, -0.1048], 'K3.5': [0.0592, 0.6786, -0.1254, 0.3205, -0.0806],
  'K4.5': [-0.0788, 0.7399, -0.286, 0.3913, 0.0144], 'K5.5': [-0.1803, 0.695, -0.1289, 0.3017, 0.0483],
  'K6.5': [-0.2697, 0.6455, -0.0736, 0.2826, 0.0853],
};
const CFG = {
  odds: [1.60, 2.30], treble: [1.70, 1.90], minEdge: 0.05, minBooks: 3, maxGap: 0.15,
  N: 25, minTeam: 8, minRef: 8, leagueN: 400, minLeague: 60,
  windowH: 24, minLeadMin: 30, perDay: 10, trebleLegs: 3, trebleHour: 6, voidAfterD: 4,
  stake: 10, tz: 'Europe/Bucharest',
};
const SKIP_TEAM = /\b(u-?1[5-9]|u-?2[0-3]|reserves?|women)\b|\s(ii|b|w)$|\(w\)/i;
const localDay = ts => new Date(ts * 1000).toLocaleDateString('sv-SE', { timeZone: CFG.tz });
const localHour = ts => Number(new Date(ts * 1000).toLocaleString('en-GB', { timeZone: CFG.tz, hour: '2-digit', hour12: false }));
const r3 = x => (x == null ? null : Math.round(x * 1000) / 1000);
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const logit = p => { const q = Math.min(0.99, Math.max(0.01, p)); return Math.log(q / (1 - q)); };
const sig = z => 1 / (1 + Math.exp(-z));
// P(X > line) for a Poisson count with mean lam (line = n.5).
const poisOver = (line, lam) => { let t = Math.exp(-lam), c = t; for (let k = 1; k <= Math.floor(line); k++) { t *= lam / k; c += t; } return 1 - c; };
const NAME = { C: 'corners', K: 'cards' };
const label = (key, side) => `${side === 'O' ? 'Over' : 'Under'} ${key.slice(1)} ${NAME[key[0]]}`;

(async () => {
  const nowS = S.now(), today = localDay(nowS);
  const st = S.loadState();
  const store = S.readJSON(S.p('ccstats.json'), { m: {} });

  // Match histories by team, league and referee.
  const team = new Map(), league = new Map(), ref = new Map(), all = [];
  const push = (map, k, v) => (map.get(k) || map.set(k, []).get(k)).push(v);
  for (const r of Object.values(store.m)) {
    if (!r) continue;
    const [ts, lg, h, a, hc, ac, hk, ak, rf] = r;
    push(team, h, { ts, cf: hc, ca: ac, kf: hk, ka: ak });
    push(team, a, { ts, cf: ac, ca: hc, kf: ak, ka: hk });
    const tot = { ts, C: hc + ac, K: hk + ak };
    push(league, lg, tot); all.push(tot);
    if (rf) push(ref, rf, tot);
  }
  for (const m of [team, league, ref]) for (const v of m.values()) v.sort((x, y) => y.ts - x.ts);
  all.sort((x, y) => y.ts - x.ts);
  const before = (arr, ts, n) => { const out = []; for (const x of arr || []) { if (x.ts < ts) { out.push(x); if (out.length >= n) break; } } return out; };
  const refKey = s => (s ? String(s).split(',')[0].trim().replace(/\s+/g, ' ').toLowerCase() || null : null);

  // Our chance of OVER for every priced line of a fixture (null when the history is too short).
  function model(rec) {
    const th = before(team.get(rec.h), rec.ts, CFG.N), ta = before(team.get(rec.a), rec.ts, CFG.N);
    if (th.length < CFG.minTeam || ta.length < CFG.minTeam) return null;
    let lgRows = before(league.get(rec.lg), rec.ts, CFG.leagueN);
    if (lgRows.length < CFG.minLeague) lgRows = before(all, rec.ts, 2000);
    const rf = before(ref.get(refKey(rec.ref)), rec.ts, CFG.N);
    const lam = {
      C: (mean(th.map(x => x.cf)) + mean(ta.map(x => x.ca))) / 2 + (mean(ta.map(x => x.cf)) + mean(th.map(x => x.ca))) / 2,
      K: (mean(th.map(x => x.kf)) + mean(ta.map(x => x.ka))) / 2 + (mean(ta.map(x => x.kf)) + mean(th.map(x => x.ka))) / 2,
    };
    const lgAvgK = mean(lgRows.map(x => x.K));
    const refAvg = rf.length >= CFG.minRef ? mean(rf.map(x => x.K)) : null;
    const out = {};
    for (const key of Object.keys(rec.l || {})) {
      const c = COEF[key];
      if (!c) continue;
      const s = key[0], line = Number(key.slice(1));
      const share = lgRows.filter(x => x[s] > line).length / lgRows.length;
      let z = c[0] + c[1] * logit(poisOver(line, lam[s])) + c[2] * logit(share);
      if (s === 'K') z += c[3] * logit(poisOver(line, refAvg ?? lgAvgK)) + c[4] * (refAvg == null ? 1 : 0);
      out[key] = sig(z);
    }
    return { p: out, lam: { C: r3(lam.C), K: r3(lam.K) }, nh: th.length, na: ta.length, refN: rf.length, refAvg: r3(refAvg) };
  }

  // Price records from 5 days ago to 2 days ahead.
  const recs = new Map();
  for (let d = -5; d <= 2; d++) {
    const date = new Date((nowS + d * 86400) * 1000).toISOString().slice(0, 10);
    for (const r of Object.values(S.readJSON(S.p(`ccodds/${date}.json`), {}))) {
      const old = recs.get(r.id);
      if (!old || (r.at || 0) > (old.at || 0)) recs.set(r.id, r);
    }
  }

  // Current view of every side of every line.
  const sel = [];
  let modelled = 0;
  for (const rec of recs.values()) {
    if (rec.ts <= nowS) continue;
    const m = model(rec);
    if (!m) continue;
    modelled++;
    for (const [key, e] of Object.entries(rec.l)) {
      if (m.p[key] == null || !e.l || e.l.t !== rec.at) continue; // only lines quoted at the latest run
      for (const side of ['O', 'U']) {
        const q = e.l[side];
        if (!q) continue;
        const p = side === 'O' ? m.p[key] : 1 - m.p[key];
        const fairO = e.l.pf ?? e.l.cf;
        const fair = fairO == null ? null : side === 'O' ? fairO : 1 - fairO;
        sel.push({
          fid: rec.id, lg: rec.lg, ts: rec.ts, hn: rec.hn, an: rec.an, key, side, id: `${rec.id}:${side}${key}`,
          p, odds: q[0], book: st.books[q[1]] || `#${q[1]}`, n: q[2], b365: q[3], fair, ref: e.l.pf != null ? 'pin' : 'cons',
          edge: p * q[0] - 1, lam: m.lam[key[0]], nh: m.nh, na: m.na, referee: rec.ref || null, refN: m.refN, refAvg: m.refAvg,
        });
      }
    }
  }

  // --- the pick log ------------------------------------------------------------------------------
  const log = S.readJSON(S.p('statsval.json'), { picks: [], trebles: [] });
  const usedFix = new Set(log.picks.map(x => x.fid));
  const ok = x => x.ts > nowS + CFG.minLeadMin * 60 && x.ts < nowS + CFG.windowH * 3600
    && x.odds >= CFG.odds[0] && x.odds <= CFG.odds[1] && x.n >= CFG.minBooks && x.edge >= CFG.minEdge
    && x.fair != null && Math.abs(x.p - x.fair) <= CFG.maxGap
    && !SKIP_TEAM.test(x.hn || '') && !SKIP_TEAM.test(x.an || '');
  const cands = sel.filter(ok).sort((a, b) => b.edge - a.edge);
  const mkPick = c => ({
    id: c.id, day: today, at: nowS, fid: c.fid, lg: c.lg, ts: c.ts, hn: c.hn, an: c.an, key: c.key, side: c.side,
    odds: c.odds, book: c.book, b365: c.b365 || undefined, n: c.n, p: r3(c.p), fair0: r3(c.fair), ref: c.ref, edge0: r3(c.edge),
    lam: c.lam, nh: c.nh, na: c.na, referee: c.referee || undefined, refN: c.key[0] === 'K' ? c.refN : undefined, refAvg: c.key[0] === 'K' ? c.refAvg ?? undefined : undefined,
  });
  // Daily treble (once a day, first run from 06:00 Bucharest): today's matches only.
  log.trebles = log.trebles || [];
  if (!log.trebles.some(t => t.day === today) && localHour(nowS) >= CFG.trebleHour) {
    const todays = cands.filter(c => localDay(c.ts) === today && !usedFix.has(c.fid));
    const legs = [], fx = new Set();
    for (const pool of [todays.filter(c => c.odds >= CFG.treble[0] && c.odds <= CFG.treble[1]), todays]) {
      for (const c of pool) { if (legs.length < CFG.trebleLegs && !fx.has(c.fid)) { legs.push(c); fx.add(c.fid); } }
    }
    if (legs.length === CFG.trebleLegs) {
      for (const c of legs) { const pk = mkPick(c); pk.treble = 1; log.picks.push(pk); usedFix.add(c.fid); }
      log.trebles.push({ day: today, at: nowS, legs: legs.map(c => c.id), odds: Math.round(legs.reduce((s, c) => s * c.odds, 1) * 100) / 100 });
    } else log.trebles.push({ day: today, at: nowS, legs: [], none: `only ${legs.length} pick(s) qualified` });
  }
  let nToday = log.picks.filter(x => x.day === today).length;
  for (const c of cands) {
    if (nToday >= CFG.perDay) break;
    if (usedFix.has(c.fid)) continue;
    log.picks.push(mkPick(c)); usedFix.add(c.fid); nToday++;
  }

  // Later price and result.
  const cur = new Map(sel.map(x => [x.id, x]));
  for (const pk of log.picks) {
    const c = cur.get(pk.id);
    if (c && nowS < pk.ts && c.fair != null) { pk.fairL = r3(c.fair); pk.oddsL = c.odds; pk.clv = r3(pk.odds * c.fair - 1); }
    if (pk.r != null) continue;
    const r = store.m[pk.fid];
    if (r) {
      const tot = pk.key[0] === 'C' ? r[4] + r[5] : r[6] + r[7], line = Number(pk.key.slice(1));
      pk.total = tot;
      pk.r = (pk.side === 'O' ? tot > line : tot < line) ? 1 : -1;
      pk.profit = Math.round(S.payoff(pk.r, pk.odds) * CFG.stake * 100) / 100;
    } else if (nowS > pk.ts + CFG.voidAfterD * 86400) { pk.r = 0; pk.profit = 0; pk.void = 1; }
  }
  const byId = new Map(log.picks.map(x => [x.id, x]));
  for (const t of log.trebles) {
    if (!t.legs.length || t.r != null) continue;
    const legs = t.legs.map(id => byId.get(id)).filter(Boolean);
    if (legs.some(x => x.r === -1)) { t.r = -1; t.profit = -CFG.stake; }
    else if (legs.every(x => x.r != null)) {
      const o = legs.filter(x => x.r === 1).reduce((s, x) => s * x.odds, 1);
      t.r = 1; t.oddsPaid = Math.round(o * 100) / 100; t.profit = Math.round((o - 1) * CFG.stake * 100) / 100;
    }
  }
  log.picks = log.picks.filter(x => x.ts > nowS - 365 * 86400);
  log.trebles = log.trebles.filter(t => t.at > nowS - 365 * 86400);
  S.writeJSON(S.p('statsval.json'), log);

  // --- page data ---------------------------------------------------------------------------------
  const lgName = id => { const L = st.leagues[id]; return L ? `${L.country ? L.country + ' – ' : ''}${L.name}` : `League ${id}`; };
  const view = pk => ({ ...pk, lg: lgName(pk.lg), pick: label(pk.key, pk.side) });
  const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
  const perfOf = list => {
    const s = list.filter(x => x.r != null && !x.void), c = list.filter(x => x.clv != null);
    return { n: list.length, settled: s.length, won: s.filter(x => x.r > 0).length, profit: Math.round(sum(s, x => x.profit) * 100) / 100,
      roi: s.length ? r3(sum(s, x => x.profit) / (s.length * CFG.stake)) : null,
      clvN: c.length, clvAvg: c.length ? r3(sum(c, x => x.clv) / c.length) : null, clvPos: c.length ? r3(c.filter(x => x.clv > 0).length / c.length) : null };
  };
  const tSet = log.trebles.filter(t => t.legs.length), tDone = tSet.filter(t => t.r != null);
  const perf = {
    all: perfOf(log.picks), corners: perfOf(log.picks.filter(x => x.key[0] === 'C')), cards: perfOf(log.picks.filter(x => x.key[0] === 'K')),
    over: perfOf(log.picks.filter(x => x.side === 'O')), under: perfOf(log.picks.filter(x => x.side === 'U')),
    trebleLegs: perfOf(log.picks.filter(x => x.treble)),
    trebles: { n: tSet.length, settled: tDone.length, won: tDone.filter(t => t.r > 0).length, profit: Math.round(sum(tDone, t => t.profit) * 100) / 100 },
  };
  const board = sel.filter(x => x.ts > nowS && x.edge > 0 && x.odds >= 1.4 && x.odds <= 3 && x.n >= 2)
    .sort((a, b) => b.edge - a.edge).slice(0, 100)
    .map(x => ({ fid: x.fid, lg: lgName(x.lg), ts: x.ts, hn: x.hn, an: x.an, pick: label(x.key, x.side), odds: x.odds, book: x.book, n: x.n,
      p: r3(x.p), fair: r3(x.fair), ref: x.ref, edge: r3(x.edge), gapOk: x.fair != null && Math.abs(x.p - x.fair) <= CFG.maxGap }));
  const out = {
    at: new Date(Date.now()).toISOString(), today,
    treble: log.trebles.find(t => t.day === today) || null,
    trebleLegs: (log.trebles.find(t => t.day === today) || { legs: [] }).legs.map(id => byId.get(id)).filter(Boolean).map(view),
    picks: log.picks.filter(x => x.day === today).map(view),
    history: log.picks.filter(x => x.day !== today).sort((a, b) => b.ts - a.ts).slice(0, 200).map(view),
    trebles: log.trebles.slice().sort((a, b) => b.at - a.at).slice(0, 60).map(t => ({ ...t, legNames: t.legs.map(id => { const x = byId.get(id); return x ? `${x.hn} – ${x.an}: ${label(x.key, x.side)} @ ${x.odds}${x.r == null ? '' : x.r > 0 ? ' ✅' : x.r < 0 ? ' ❌' : ' void'}` : id; }) })),
    board, perf, settings: CFG,
    status: { fixturesPriced: [...recs.values()].filter(r => r.ts > nowS).length, modelled, statsStored: Object.values(store.m).filter(Boolean).length, betNames: st.ccBetNames || {} },
  };
  S.writeJSON(S.p('../../docs/data/sm/statsval.json'), out);
  console.log('statsval.js', JSON.stringify({ today: out.picks.length, treble: out.treble, board: board.length, modelled, perf: perf.all }));
})().catch(e => { console.error('statsval.js failed:', e.message); process.exitCode = 1; });
