// Corners and cards of finished matches (for scripts/sm/statsval.js), from API-Football
// /fixtures?ids=… (20 matches per call, statistics included).
// Fetched only where needed: the last 25 matches of every team that plays in a fixture with
// corners/cards prices in the next 3 days, and the Stats value picks waiting for a result.
// data/af/ccstats.json: m[fixture id] = [kick-off, league, home id, away id, home corners,
// away corners, home cards, away cards, referee] (cards = yellow + red); null = no statistics.
const S = require('../sm/smlib');
const A = require('./aflib');

const N = 25, MAX_CALLS = Number(process.env.CC_MAX_CALLS || 150), KEEP_D = 450;
const refKey = s => (s ? String(s).split(',')[0].trim().replace(/\s+/g, ' ').toLowerCase() || null : null);

function parse(f) {
  const st = f.statistics || [];
  const h = f.teams.home.id, a = f.teams.away.id;
  const of = id => { const t = st.find(x => x.team && x.team.id === id); return t ? t.statistics || [] : null; };
  const sh = of(h), sa = of(a);
  if (!sh || !sa || !sh.length || !sa.length) return null;
  const val = (list, type) => { const x = list.find(s => s.type === type); return x ? Number(x.value) || 0 : null; };
  const hc = val(sh, 'Corner Kicks'), ac = val(sa, 'Corner Kicks');
  if (hc == null || ac == null) return null;
  const cards = list => (val(list, 'Yellow Cards') || 0) + (val(list, 'Red Cards') || 0);
  return [f.fixture.timestamp, f.league.id, h, a, hc, ac, cards(sh), cards(sa), refKey(f.fixture.referee)];
}

(async () => {
  if (!S.needKey('af/ccstats.js')) return;
  const st = S.loadState();
  const nowS = S.now();
  const store = S.readJSON(S.p('ccstats.json'), { m: {}, miss: {} });
  store.miss = store.miss || {};

  // Teams in fixtures with corners/cards prices, soonest kick-off first.
  const teamsSoon = new Map();
  for (let d = 0; d <= 3; d++) {
    const date = new Date((nowS + d * 86400) * 1000).toISOString().slice(0, 10);
    for (const r of Object.values(S.readJSON(S.p(`ccodds/${date}.json`), {}))) {
      if (r.ts < nowS) continue;
      for (const t of [r.h, r.a]) if (!teamsSoon.has(t) || teamsSoon.get(t) > r.ts) teamsSoon.set(t, r.ts);
    }
  }
  // Finished matches by team, from the season files.
  const byTeam = new Map();
  const seasonsDir = S.p('seasons');
  const fs = require('fs');
  for (const file of fs.existsSync(seasonsDir) ? fs.readdirSync(seasonsDir) : []) {
    const yr = Number((file.match(/-(\d{4})\.json$/) || [])[1]);
    if (yr && yr < new Date(nowS * 1000).getUTCFullYear() - 1) continue;
    for (const r of S.readJSON(`${seasonsDir}/${file}`, { m: [] }).m) {
      if (r[4] == null || r[1] > nowS) continue;
      for (const t of [r[2], r[3]]) if (teamsSoon.has(t)) (byTeam.get(t) || byTeam.set(t, []).get(t)).push(r);
    }
  }
  const want = (fid, ts) => !(fid in store.m) || (store.m[fid] == null && (store.miss[fid] || 0) < 3 && ts > nowS - 5 * 86400);
  const queue = [];
  const seen = new Set();
  const add = (fid, ts, pri) => { if (!seen.has(fid) && want(fid, ts)) { seen.add(fid); queue.push([fid, pri]); } };
  // 1) Stats value picks waiting for a result (kicked off 2+ hours ago).
  for (const pk of S.readJSON(S.p('statsval.json'), { picks: [] }).picks) if (pk.r == null && pk.ts < nowS - 2 * 3600) add(pk.fid, pk.ts, 0);
  // 2) Each team's last 25 matches, teams playing soonest first, newest matches first.
  for (const [t, soon] of [...teamsSoon].sort((x, y) => x[1] - y[1])) {
    const rows = (byTeam.get(t) || []).sort((x, y) => y[1] - x[1]).slice(0, N);
    rows.forEach((r, i) => add(r[0], r[1], 1 + (soon - nowS) / 86400 + i / 100));
  }
  queue.sort((x, y) => x[1] - y[1]);

  let calls = 0, got = 0, none = 0, stop = null;
  for (let i = 0; i < queue.length && calls < MAX_CALLS; i += 20) {
    const ids = queue.slice(i, i + 20).map(x => x[0]);
    let resp;
    try { resp = (await A.get('/fixtures', { ids: ids.join('-') })).response || []; calls++; }
    catch (e) { if (e.rateLimited) { stop = e.message; break; } console.log('fixtures ids failed:', e.message); calls++; continue; }
    const back = new Set();
    for (const f of resp) {
      back.add(f.fixture.id);
      if (!A.FINISHED.has(f.fixture.status.short)) continue;
      const row = parse(f);
      store.m[f.fixture.id] = row;
      if (row) { got++; delete store.miss[f.fixture.id]; } else { none++; store.miss[f.fixture.id] = (store.miss[f.fixture.id] || 0) + 1; }
    }
    for (const id of ids) if (!back.has(id)) { store.m[id] = null; store.miss[id] = (store.miss[id] || 0) + 1; }
  }
  // Keep about 15 months.
  for (const [id, r] of Object.entries(store.m)) if (r && r[0] < nowS - KEEP_D * 86400) delete store.m[id];
  S.writeJSON(S.p('ccstats.json'), store);
  const log = { job: 'ccstats', teams: teamsSoon.size, queued: queue.length, fetched: got, noStats: none, stored: Object.keys(store.m).length, stopped: stop, calls: A.callCount(), left: A.remaining() };
  S.saveState(st, log);
  console.log('af/ccstats.js', JSON.stringify(log));
})().catch(e => { console.error('af/ccstats.js failed:', e.message); process.exitCode = 1; });

