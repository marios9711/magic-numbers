# Magic Numbers Predictions

Started as a test of the method in *Οι μαγικοί αριθμοί του ποδοσφαίρου* (Κώστας Μπέζας). That method did not beat simple baselines, so the project now looks for **bookmaker prices that beat Pinnacle's** (the sharp market), and tracks live in-play patterns. Research tool, paper betting only, not betting advice.

Site: https://marios9711.github.io/magic-numbers/ (main site) · `slip.html` (daily slip, Pinnacle picks, live patterns).

## What runs (as of 3 Dec 2026)

| Job | Where | When | What it does |
|---|---|---|---|
| **Daily slip (API-Football)** `.github/workflows/apifootball.yml` | GitHub Actions | 07:07, 13:07, 18:07, 23:07 Bucharest (started by the Cloudflare worker) | Fixtures and results (`scripts/af/results.js`), every bookmaker's odds for today + 2 days (`scripts/af/odds.js`), past seasons (`scripts/af/history.js`), the daily slip (`scripts/sm/slip.js`), **Pinnacle picks** (`scripts/sm/pinpicks.js`), Telegram messages (`scripts/sm/notify.js`). Data in `data/af/`, site data in `docs/data/sm/`. |
| **Live logger** `live/worker.js` | Cloudflare Worker `magic-numbers-live` (D1 database) | every minute | Live matches from API-Football, live patterns (2-0 at 30', late two-goal lead, half-time 1-0 …), Telegram alerts, grading, line-up checks for slip picks. Deploys automatically from `live/` on every commit. |
| **Backup source** `.github/workflows/fdco.yml` | GitHub Actions | 04:17 and 16:47 UTC (GitHub often starts it hours late) | football-data.co.uk fixtures/results/odds (`scripts/fdco.js`) + Pinnacle prices from The Odds API (`scripts/pinnacle.js`), builds the main site (`scripts/build.js` → `docs/data/`). |
| **Probe** `.github/workflows/probe.yml` | GitHub Actions | by hand | Checks the API-Football plan and bookmaker list (3 requests) → `data/probe.json`. |

## Secrets

- GitHub: `APIFOOTBALL_KEY` (API-Football Pro, 7,500 requests/day), `ODDSAPI_KEY` (The Odds API, free 500 credits/month), `TG_TOKEN`, `TG_CHAT` (Telegram bot), `LIVE_LOG_URL` (worker address).
- Cloudflare worker: `APIFOOTBALL_KEY`, `TG_TOKEN`, `TG_CHAT`, `TG_LIVE_CHAT`, `GH_TOKEN` (starts the slip workflow).

## Kept for reference (nothing writes to these any more)

- `data/sm/`: Sportmonks trial data (prices, picks, seasons), 12–25 Nov 2026. Used to test new rules.
- `docs/api/`: the original book-method site (API-Football free plan), frozen on 10 Nov 2026. Its scripts (`scripts/collect.js`, `odds.js`, `shop.js`, `backtest.js`) and data (`data/days/`, `data/seasons/`, `data/odds.json`) are still here; the workflows that ran them were removed on 3 Dec 2026 and can be brought back from git history.
- `data/hist/`: historical football-data.co.uk odds 2022–26 used for the price tests (downloaded once by the removed `history.yml`; `scripts/hist.js` still does it).

## Notes

- Results are judged on the 90-minute score. Friendlies, youth, women's and reserve leagues are left out.
- Picks are judged mainly on whether the price taken beat Pinnacle's later price (closing-line value), and on €10 paper stakes.
