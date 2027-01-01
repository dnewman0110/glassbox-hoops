# Glassbox Hoops

College basketball player and team ratings where the whole formula is public and adjustable.

- `public/formula.js` — the entire rating formula (about 150 lines). The browser and the API both run this file.
- `public/` — the site (no build step): players, teams, formula page, per-player "receipt", weight sliders, shareable formula links, CSV export.
- `src/worker.js` — Cloudflare Worker: serves the site, a JSON/CSV API, and a nightly refresh.
- `src/ingest.js` — pulls raw stats from the CollegeBasketballData.com API. No rating math happens here.
- `public/shared.js` — conference names, "are the games final" status and the paste-ready text, shared by the site and the Worker.
- `test/` — `npm test` (tests: formula, hand-rebuildable ratings, game ratings, conferences and same-day status, ingest against API-shaped payloads).
- `backtest/` + [BACKTEST.md](BACKTEST.md) — the formula scored against two full seasons of real games.

## Run locally

    npm install
    npm test
    npm run dev        # http://localhost:8787, serves demo data until a real refresh has run

## API

| Route | Returns |
|---|---|
| `/api/ratings` | Players and teams with every intermediate number. Optional `?w=off:22,def:18,...&k=6&roster=40&results=60` |
| `/api/ratings.csv` | Player ratings with raw value, z-score and contribution per component |
| `/api/daily` | One day's box-score lines with Game ratings and the arithmetic behind each, plus how many games are final. Games in progress are included and marked `live: 1`; they update every minute. Optional `?date=YYYY-MM-DD` (default: the most recent game day), `?conf=a10,mwc,big-east`, `?confgames=1`, `?limit=10`, `?raw=1` for unrated lines and the schedule |
| `/feed/<conf>.xml` | Atom feed with one entry per day once that conference's games are all final. `/feed/a10+mwc+big-east.xml` combines conferences; `/feed/all.xml` is all of Division I |
| `/api/dataset` | The raw inputs, before any rating math |
| `/api/formula` | Components, default weights and constants |
| `POST /api/admin/refresh` | Re-pull stats now (needs `Authorization: Bearer $ADMIN_TOKEN`) |

## Deploy

See [DEPLOY.md](DEPLOY.md).

## Contributing

The formula is meant to be argued with. Comment, blame, or send a pull request: see [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under the [MIT License](LICENSE).

## Status

Live at https://glassboxhoops.com with real 2026-27 data since 2026-12-31 (custom domain attached
2027-01-01; the workers.dev address is turned off). The home page is yesterday's top performers; season player and team ratings are alongside.
A nightly refresh makes 5 stats-API calls plus ESPN roster lookups for positions the stats API leaves blank.
During games, a one-minute check reads ESPN's public box score for every game in progress, so the top-performers list moves while the games are played; lines from a game that is not over never count toward percentiles, schedule strength, the bracket or the feeds.
The demo dataset is synthetic and is only a fallback if the stored data is ever missing.
Known weak spots are listed in CLAUDE.md under "Things that are NOT verified".
