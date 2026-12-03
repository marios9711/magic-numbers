// One-off check (3 API requests): the plan, which bookmakers API-Football offers on our plan (is Pinnacle
// there?) and what an all-bookmakers odds page costs. Writes data/probe.json for review.
const path = require('path');
const { ROOT, writeJSON } = require('./lib');
const rate = {};
const get = async url => {
  const r = await fetch('https://v3.football.api-sports.io' + url, { headers: { 'x-apisports-key': process.env.APIFOOTBALL_KEY } });
  // Per-minute and per-day limits as the API reports them (no key in these headers).
  for (const h of ['x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-requests-limit', 'x-ratelimit-requests-remaining']) if (r.headers.get(h)) rate[h] = r.headers.get(h);
  return r.json();
};
(async () => {
  const out = { at: new Date().toISOString() };
  // Plan check (Marios bought Pro on 3 Dec 2026): which plan this key is on, and today's use. No key in the output.
  try {
    const s = (await get('/status')).response || {};
    out.plan = { plan: s.subscription && s.subscription.plan, active: s.subscription && s.subscription.active,
      end: s.subscription && s.subscription.end, requests: s.requests };
  } catch (e) { out.planErr = e.message; }
  try {
    const b = await get('/odds/bookmakers');
    out.bookmakers = (b.response || []).map(x => `${x.id}:${x.name}`);
    out.pinnacle = (b.response || []).filter(x => /pinnacle/i.test(x.name)).map(x => x.id);
    out.bookErrors = b.errors;
  } catch (e) { out.bookErr = e.message; }
  await new Promise(r => setTimeout(r, 7000));
  try {
    const d = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
    const o = await get(`/odds?date=${d}&page=1`);
    const resp = o.response || [];
    out.allBooks = {
      date: d, paging: o.paging, results: o.results, fixturesOnPage: resp.length, errors: o.errors,
      booksPerFixture: resp.map(f => (f.bookmakers || []).length),
      withPinnacle: resp.filter(f => (f.bookmakers || []).some(b => /pinnacle/i.test(b.name))).length,
      sampleBooks: resp[0] ? (resp[0].bookmakers || []).map(b => b.name) : [],
    };
  } catch (e) { out.oddsErr = e.message; }
  out.rate = rate;
  writeJSON(path.join(ROOT, 'data/probe.json'), out);
  console.log(JSON.stringify(out).slice(0, 2000));
})();
