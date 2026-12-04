// "Bet365 beats Pinnacle" picks across every league in the price record (no API calls; runs after
// odds.js). Marios, 2 Dec 2026: more leagues, strict filters, only the best few a day, to Telegram.
//
// For each match and selection (home, draw, away, over 2.5, under 2.5):
//   chance = Pinnacle's margin-free chance (power method) at the latest snapshot
//   edge   = Bet365's price x chance - 1
// A selection becomes a pick when ALL of these hold:
//   - Pinnacle priced it at this snapshot AND at an earlier one (not a one-off or stale line)
//   - Pinnacle's own margin on that market is at most MAX_MARGIN (a low margin = a market Pinnacle
//     trusts; in thin leagues it widens its margin, and its price says less)
//   - Bet365's price is 1.50–4.00 and beats Pinnacle's fair price by at least MIN_EDGE (3%)
//   - Pinnacle's chance has not dropped 3+ points since we first saw the match (money against it)
//   - kick-off from 30 minutes to 24 hours ahead; no friendlies / youth / women / reserves
// Then: one pick per match (ever), ranked by edge, at most PER_DAY picks per Bucharest day.
// Picks are logged the first time they appear and never changed. Scored by beating Pinnacle's later
// price (odds x later fair chance - 1) and paper profit at €10.
const S = require('./smlib');

const CFG = {
  keys: ['1', 'X', '2', 'O2.5', 'U2.5'],
  minEdge: 0.03, odds: [1.5, 4.0], maxMargin: 0.06, maxAgainst: 0.03,
  minLeadMin: 30, windowH: 24, perDay: 5, stake: 10, tz: 'Europe/Bucharest',
};
const SKIP_LEAGUE = /friendl|u1[5-9]|u2[0-3]|youth|junior|women|femen|feminin|frauen|reserve|primavera|\bii\b|\bb team\b/i;
// Youth / reserve / women's sides by team name (4 Dec 2026: "Charlton Athletic U21" in "Premier League 2").
const SKIP_TEAM = /\b(u-?1[5-9]|u-?2[0-3]|reserves?|women)\b|\s(ii|b|w)$|\(w\)/i;
const GROUP = { '1': ['1', 'X', '2'], X: ['1', 'X', '2'], '2': ['1', 'X', '2'], 'O2.5': ['O2.5', 'U2.5'], 'U2.5': ['O2.5', 'U2.5'] };
const localDay = ts => new Date(ts * 1000).toLocaleDateString('sv-SE', { timeZone: CFG.tz });
const r3 = x => (x == null ? null : Math.round(x * 1000) / 1000);
// Value of a [t, v...] series as of minute T (null if nothing yet).
const at = (series, T) => { let v = null; for (const e of series || []) { if (e[0] > T) break; v = e; } return v; };

function bookIds(books) {
  const id = re => Object.keys(books).find(k => re.test(books[k] || ''));
  return { pin: id(/^pinnacle/i), b365: id(/^bet365$/i) || id(/bet365/i) };
}

// Candidates in one price record as of minute T (T = a snapshot time).
function candidates(rec, T, ids, leagueName) {
  const out = [];
  if (!ids.pin || !ids.b365 || !rec.o) return out;
  if (SKIP_LEAGUE.test(leagueName || '') || SKIP_TEAM.test(rec.hn || '') || SKIP_TEAM.test(rec.an || '')) return out;
  for (const key of CFG.keys) {
    const o = rec.o[key];
    if (!o) continue;
    const pfNow = at(o.pf, T);
    if (!pfNow) continue;
    // Pinnacle quoted it at this snapshot (pfAt when T is the latest snapshot; otherwise its raw price
    // series must not have gone quiet — approximated by o.ta when present) and at an earlier one.
    const pinSeen = o.ta && o.ta[ids.pin] != null ? o.ta[ids.pin] >= T : (o.pfAt == null || o.pfAt >= T);
    if (!pinSeen || !(o.pf[0][0] < T)) continue;
    const b = at(o.tr && o.tr[ids.b365], T);
    if (!b) continue;
    if (o.ta && o.ta[ids.b365] != null && o.ta[ids.b365] < T) continue; // bet365 stopped quoting
    const odds = b[1];
    // Pinnacle's margin on the whole market (all its selections at T).
    const pinPrices = GROUP[key].map(k => { const s = rec.o[k] && at(rec.o[k].tr && rec.o[k].tr[ids.pin], T); return s && s[1]; });
    if (pinPrices.some(p => !(p > 1))) continue;
    const margin = pinPrices.reduce((s, p) => s + 1 / p, 0) - 1;
    const fair = pfNow[1], first = o.pf[0][1];
    out.push({ key, odds, fair, edge: odds * fair - 1, margin, move: fair - first, pinOdds: pinPrices[GROUP[key].indexOf(key)] });
  }
  return out;
}

const passes = (c, rec, T) => c.edge >= CFG.minEdge && c.odds >= CFG.odds[0] && c.odds <= CFG.odds[1]
  && c.margin <= CFG.maxMargin && c.move > -CFG.maxAgainst
  && rec.ts > T * 60 + CFG.minLeadMin * 60 && rec.ts < T * 60 + CFG.windowH * 3600;

// New picks for snapshot minute T, given the log so far (mutates log).
function pick(recs, T, ids, leagueName, log, skip = new Set()) {
  const used = new Set([...log.map(x => x.fid), ...skip]), count = {};
  for (const x of log) count[x.day] = (count[x.day] || 0) + 1;
  const cands = [];
  for (const rec of recs) {
    if (used.has(rec.id)) continue;
    for (const c of candidates(rec, T, ids, leagueName(rec.lg))) if (passes(c, rec, T)) cands.push({ ...c, rec });
  }
  cands.sort((a, b) => b.edge - a.edge);
  const fresh = [];
  for (const c of cands) {
    const day = localDay(T * 60);
    if ((count[day] || 0) >= CFG.perDay || used.has(c.rec.id)) continue;
    const r = c.rec;
    const pk = {
      id: `${r.id}:${c.key}`, day, at: T * 60, fid: r.id, lg: r.lg, ts: r.ts, hn: r.hn, an: r.an, key: c.key, mk: S.marketOf(c.key),
      odds: c.odds, book: 'bet365', fair0: r3(c.fair), edge0: r3(c.edge), margin: r3(c.margin), move0: r3(c.move), pinOdds: c.pinOdds,
      minOdds: Math.ceil((1 + CFG.minEdge) / c.fair * 100) / 100,
    };
    log.push(pk); fresh.push(pk); used.add(r.id); count[day] = (count[day] || 0) + 1;
  }
  return fresh;
}

// Later Pinnacle price (until kick-off) and result.
function update(log, byFid, T, ids, result) {
  for (const pk of log) {
    const rec = byFid.get(pk.fid), o = rec && rec.o && rec.o[pk.key];
    if (o && T * 60 < pk.ts) {
      const pf = at(o.pf, T);
      if (pf && pf[0] > Math.floor(pk.at / 60)) { pk.fairL = r3(pf[1]); pk.clv = r3(pk.odds * pf[1] - 1); }
      const b = at(o.tr && o.tr[ids.b365], T); if (b) pk.oddsL = b[1];
    }
    const res = result[pk.fid];
    if (res && pk.r == null) {
      const r = S.settle(pk.key, res[0], res[1], res[2], res[3]);
      if (r != null) {
        pk.score = `${res[0]}-${res[1]}`; pk.r = r;
        pk.profit = Math.round(S.payoff(r, pk.odds) * CFG.stake * 100) / 100;
      }
    }
  }
}

function loadRecs(nowS, from = -5, to = 3) {
  const byFid = new Map();
  for (let d = from; d <= to; d++) {
    const date = new Date((nowS + d * 86400) * 1000).toISOString().slice(0, 10);
    for (const r of Object.values(S.readJSON(S.p(`odds/${date}.json`), {}))) {
      const old = byFid.get(r.id), l = x => (x.snaps || []).slice(-1)[0] || 0;
      if (!old || l(r) > l(old)) byFid.set(r.id, r);
    }
  }
  return byFid;
}

function results(st, leagues) {
  const result = {};
  const byLeague = {};
  for (const [sid, lg] of Object.entries(st.seasonLeague || {})) (byLeague[lg] = byLeague[lg] || []).push(sid);
  for (const lg of leagues) {
    const L = st.leagues[lg];
    const sids = L && L.seasons ? L.seasons.slice(0, 1) : (byLeague[lg] || []);
    for (const sid of sids) for (const r of S.readJSON(S.p(`seasons/${sid}.json`), { m: [] }).m) result[r[0]] = [r[4], r[5], r[6], r[7]];
  }
  return result;
}

function summary(log) {
  const settled = log.filter(x => x.r != null), withClv = log.filter(x => x.clv != null);
  const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
  return {
    logged: log.length, settled: settled.length, won: settled.filter(x => x.r > 0).length,
    profit: Math.round(sum(settled, x => x.profit) * 100) / 100,
    roi: settled.length ? r3(sum(settled, x => x.profit) / (settled.length * CFG.stake)) : null,
    clvN: withClv.length, clvAvg: withClv.length ? r3(sum(withClv, x => x.clv) / withClv.length) : null,
    clvPos: withClv.length ? r3(withClv.filter(x => x.clv > 0).length / withClv.length) : null,
  };
}

function main() {
  const st = S.loadState();
  const ids = bookIds(st.books);
  if (!ids.pin || !ids.b365) { console.log('pinpicks.js: Pinnacle / bet365 not in the bookmaker list yet — skipping.'); return; }
  const nowS = S.now(), T = Math.floor(nowS / 60);
  const byFid = loadRecs(nowS);
  const recs = [...byFid.values()].filter(r => (r.snaps || []).slice(-1)[0] >= T - 6 * 60); // priced in the last 6 h
  const leagueName = lg => { const L = st.leagues[lg]; return L ? L.name : ''; };
  const file = S.p('pinpicks.json'), data = S.readJSON(file, { picks: [] });
  // Each record is judged at its own latest snapshot (this run's).
  const fresh = [];
  for (const rec of recs) rec._T = rec.snaps.slice(-1)[0];
  const groups = new Map();
  for (const rec of recs) { const g = groups.get(rec._T) || []; g.push(rec); groups.set(rec._T, g); }
  // Matches already on the daily slip are not repeated as Pinnacle picks (Marios, 4 Dec 2026).
  const onSlip = new Set(S.readJSON(S.p('picks.json'), { picks: [] }).picks.map(x => x.fid));
  for (const [t, g] of [...groups].sort((a, b) => a[0] - b[0])) fresh.push(...pick(g, t, ids, leagueName, data.picks, onSlip));
  for (const rec of recs) delete rec._T;
  const result = results(st, new Set(data.picks.map(x => x.lg)));
  update(data.picks, byFid, T, ids, result);
  data.picks = data.picks.filter(x => x.ts > nowS - 180 * 86400);
  data.settings = CFG; data.at = new Date(Date.now()).toISOString(); data.perf = summary(data.picks);
  S.writeJSON(file, data);
  const lgName = id => { const L = st.leagues[id]; return L ? `${L.country ? L.country + ' – ' : ''}${L.name}` : `League ${id}`; };
  const view = pk => ({ ...pk, lg: lgName(pk.lg), pick: S.label(pk.key, pk.hn, pk.an) });
  S.writeJSON(S.p('../../docs/data/sm/pinpicks.json'), {
    at: data.at, settings: CFG, perf: data.perf,
    upcoming: data.picks.filter(x => x.ts > nowS).sort((a, b) => a.ts - b.ts).map(view),
    history: data.picks.filter(x => x.ts <= nowS).sort((a, b) => b.ts - a.ts).slice(0, 200).map(view),
    tracked: recs.filter(r => r.ts > nowS).length,
  });
  console.log('pinpicks.js', JSON.stringify({ new: fresh.length, tracked: recs.length, perf: data.perf }));
}

if (require.main === module) { try { main(); } catch (e) { console.error('pinpicks.js failed:', e.message); process.exitCode = 1; } }
module.exports = { main, CFG, candidates, passes, pick, update, loadRecs, results, summary, bookIds, at };
