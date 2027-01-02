import { computeRatings, computeBracket, rateDay, BRACKET, COMPONENTS, DEFAULTS, GAME } from '../public/formula.js';
import { ackPush, saveSubscription, sendPush, setupPage, subscriptionCount } from './webpush.js';
import { callback as xCallback, connect as xConnect } from './xconnect.js';
import { donePushes, flushPushes, pendingPushes, queuePush, verifyGithub } from './outbox.js';
import { buildDist, confKey, confLabel, dayStatus, filterLines, lineResult, percentile, performersText, prettyDay, resolveConfs, trackTiming } from '../public/shared.js';
import { ingest, fetchSlate, pullDay, gameDay, scheduleStrength, buildResults, espnLines, fetchSummary, liveGames, mergeLines, nextCheck, playerIndex } from './ingest.js';

const KEY = 'dataset:current';
const DAY_KEY = 'daily:', LIVE_KEY = 'live:', POS_KEY = 'positions', DIST_KEY = 'dist:season';
// Game days are kept 200 days so a whole season (Nov-Apr) is available for percentiles.
const DAY_TTL = 200 * 86400, POS_TTL = 7 * 86400, LIVE_TTL = 3 * 86400;
const NIGHTLY = '17 10 * * *';
// Same-day updates: at most one stats-API pull per PULL_GAP while games are finishing.
const PULL_GAP_MS = 25 * 60e3, MAX_PULLS_PER_DAY = 24, MAX_PULLS_AFTER_DONE = 3;
// ESPN game summaries read per one-minute check; on a night with more games in progress than this they take turns.
const MAX_LIVE_READS = 30, LATE_MS = 20 * 60e3;
const HOST = 'glassboxhoops.com';
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const json = (body, init = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), {
  ...init, headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*',
    'cache-control': 'public, max-age=300', ...(init.headers || {}) } });

async function loadDataset(env, request) {
  const stored = await env.DATA.get(KEY);
  if (stored) return stored;
  const res = await env.ASSETS.fetch(new Request(new URL('/demo-dataset.json', request.url)));
  return res.text();
}

// ?w=off:22,def:18,...&k=6&roster=40&results=60  — any subset; the rest stay default.
function settingsFromQuery(url) {
  const s = { weights: {} };
  for (const pair of (url.searchParams.get('w') || '').split(',')) {
    const [k, v] = pair.split(':');
    if (COMPONENTS.some(c => c.key === k) && isFinite(+v)) s.weights[k] = Math.max(0, Math.min(100, +v));
  }
  const pick = (q, field, lo, hi) => { const v = url.searchParams.get(q);
    if (v !== null && isFinite(+v)) s[field] = Math.max(lo, Math.min(hi, +v)); };
  pick('k', 'minutesK', 0, 40); pick('roster', 'teamRoster', 0, 100); pick('results', 'teamResults', 0, 100);
  return s;
}

const csvCell = v => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
function playersCsv(r) {
  const head = ['rank', 'ovr', 'player', 'team', 'conf', 'pos', 'mpg', 'reliability', 'composite_z',
    ...COMPONENTS.flatMap(c => [`${c.key}_raw`, `${c.key}_z`, `${c.key}_contrib`])];
  const f = v => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v);
  const lines = r.players.map(p => [p.rank, p.ovr, p.name, p.team, p.conf, p.pos, p.mpg, f(p.reliability), f(p.composite),
    ...COMPONENTS.flatMap(c => [f(p.raw[c.key]), f(p.z[c.key]), f(p.contrib[c.key])])].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\n');
}

const storedDates = async env => (await env.DATA.list({ prefix: DAY_KEY })).keys.map(k => k.name.slice(DAY_KEY.length)).filter(isDate);

// Season-to-date distribution of Game ratings per conference, for the percentile on each line.
// Rebuilt from every stored game day of the current season whenever new lines arrive.
// Every stored game day of the current season, oldest first.
async function seasonDays(env, dataset) {
  const seasonStart = `${dataset.meta.season - 1}-10-01`;
  const dates = (await storedDates(env)).filter(d => d >= seasonStart).sort();
  const days = [];
  for (const d of dates) {
    const day = await env.DATA.get(DAY_KEY + d, 'json');
    // A game still in progress counts toward nothing: not percentiles, schedule strength or the bracket.
    if (day) days.push(day.lines && day.lines.some(l => l.live) ? { ...day, lines: day.lines.filter(l => !l.live) } : day);
  }
  return days;
}

async function rebuildDist(env, dataset, days) {
  days = days || await seasonDays(env, dataset);
  const lines = [];
  for (const day of days) if (day.lines && day.lines.length) lines.push(...rateDay(day, dataset.teams));
  const conf = buildDist(lines);
  const dist = { season: dataset.meta.season, updatedAt: new Date().toISOString(), days: days.length,
    sizes: Object.fromEntries(Object.entries(conf).map(([k, v]) => [k, v.length])), conf };
  await env.DATA.put(DIST_KEY, JSON.stringify(dist));
  return dist;
}

// One-time season backfill: pull every game day in [from, to] (one stats call each).
async function backfill(env, from, to) {
  const dataset = JSON.parse(await env.DATA.get(KEY));
  let stored = 0, calls = 0;
  for (let d = from; d <= to; d = new Date(Date.parse(`${d}T12:00:00Z`) + 86400e3).toISOString().slice(0, 10)) {
    const old = await env.DATA.get(DAY_KEY + d, 'json');
    const day = await pullDay({ apiKey: env.CBBD_API_KEY, day: d, teams: dataset.teams, players: dataset.players }); calls++;
    if (day.games && (!old || day.games >= old.games)) {
      if (old && old.slate) { day.slate = old.slate; day.updatedAt = old.updatedAt; day.timing = old.timing; }
      await env.DATA.put(DAY_KEY + d, JSON.stringify(day), { expirationTtl: DAY_TTL }); stored++;
    }
  }
  dataset.meta.dailyDates = (await storedDates(env)).sort().reverse();
  const days = await seasonDays(env, dataset);
  dataset.meta.sos = scheduleStrength(dataset.teams, days);
  dataset.games = buildResults(dataset.teams, days);
  await env.DATA.put(KEY, JSON.stringify(dataset));
  const dist = await rebuildDist(env, dataset, days);
  return { from, to, calls, storedDays: stored, sos: dataset.meta.sos, dist: { days: dist.days, sizes: dist.sizes } };
}

// The full nightly refresh: season stats, positions, and the last few game days.
async function refresh(env, days = 3) {
  const knownPositions = (await env.DATA.get(POS_KEY, 'json')) || {};
  const { days: dayList, positionCache, ...dataset } = await ingest({ apiKey: env.CBBD_API_KEY,
    season: env.SEASON ? +env.SEASON : undefined, days, knownPositions, log: m => console.log(m) });
  // Each game day is stored on its own so the site can page back through recent nights.
  // The schedule/status block (slate) comes from the live check, so keep it when re-storing a day.
  for (const d of dayList) {
    const old = await env.DATA.get(DAY_KEY + d.date, 'json');
    if (old && old.slate) {
      d.slate = old.slate; d.updatedAt = old.updatedAt; d.timing = old.timing;
      // Games the stats API does not have yet keep the lines read from ESPN.
      d.lines = mergeLines(d.lines, (old.lines || []).filter(l => l.src === 'espn'), {}, old.slate, dataset.teams);
      d.games = new Set(d.lines.filter(l => !l.live).map(l => l.gameId)).size;
    }
    await env.DATA.put(DAY_KEY + d.date, JSON.stringify(d), { expirationTtl: DAY_TTL });
  }
  // The cache expires weekly so positions ESPN adds or corrects later are picked up.
  if (Object.keys(positionCache).length !== Object.keys(knownPositions).length) {
    await env.DATA.put(POS_KEY, JSON.stringify(positionCache), { expirationTtl: POS_TTL });
  }
  dataset.meta.dailyDates = [...new Set([...(await storedDates(env)), ...dayList.map(d => d.date)])].sort().reverse();
  if (!dataset.daily && dataset.meta.dailyDates.length) {
    dataset.daily = await env.DATA.get(DAY_KEY + dataset.meta.dailyDates[0], 'json');
  }
  // Schedule strength comes from the season's stored games (Division I opponents only).
  const season = await seasonDays(env, dataset);
  dataset.meta.sos = scheduleStrength(dataset.teams, season);
  dataset.games = buildResults(dataset.teams, season);   // every D-I result, for the bracket
  await env.DATA.put(KEY, JSON.stringify(dataset));
  await rebuildDist(env, dataset, season); // opponent strength changes nightly, so re-rate the season
  console.log(`refreshed: ${dataset.players.length} players, ${dataset.teams.length} teams, ${dayList.length} game days, ${dataset.meta.apiCalls} API calls, `
    + `schedule strength for ${dataset.meta.sos.teams} teams from ${dataset.meta.sos.gamesStored} of ${dataset.meta.sos.gamesPlayed} team-games`);
  return dataset.meta;
}

// The live check, every minute. ESPN's scoreboard (free) says which games are on or final.
// Games in progress get their box score from ESPN's game summary on every check, so the day's
// list moves during the game; the stats API is still called, sparingly, for finished games.
async function liveTick(env, now = new Date()) {
  const date = gameDay(now), t = now.getTime();
  const state = (await env.DATA.get(LIVE_KEY + date, 'json')) || { have: 0, pulledAt: 0, pulls: 0, afterDone: 0, sig: '' };
  state.fetched ||= {};
  if (state.nextAt > t) return { date, idleUntil: new Date(state.nextAt).toISOString() };
  const saveState = () => env.DATA.put(LIVE_KEY + date, JSON.stringify(state), { expirationTtl: LIVE_TTL });
  const text = await env.DATA.get(KEY);
  if (!text || !env.CBBD_API_KEY) return { date, skipped: 'no dataset yet' };
  const dataset = JSON.parse(text);
  const slate = await fetchSlate(date, dataset.teams);
  if (!slate.length) {   // no games today, or ESPN did not answer: look again soon if games were on
    state.nextAt = t + (state.sig ? 2 : 20) * 60e3; await saveState();
    return { date, games: 0 };
  }
  const playing = slate.filter(g => g.state !== 'off');
  const finals = playing.filter(g => g.state === 'post').length, allDone = playing.length > 0 && finals === playing.length;
  const sig = slate.map(g => g.state[1]).join('');

  let day = (await env.DATA.get(DAY_KEY + date, 'json')) || { date, games: 0, lines: [] };
  let official = day.lines.filter(l => l.src !== 'espn');
  const espnOld = day.lines.filter(l => l.src === 'espn');
  const gamesIn = lines => new Set(lines.map(l => l.gameId)).size;

  // Stats API: at most one pull per PULL_GAP, and only considered every fifth minute so that two
  // checks a minute apart can never both decide to pull.
  const wantPull = now.getUTCMinutes() % 5 === 0 && finals > state.have && state.pulls < MAX_PULLS_PER_DAY
    && t - state.pulledAt >= PULL_GAP_MS && (!allDone || state.afterDone < MAX_PULLS_AFTER_DONE);
  let pulled = false;
  if (wantPull) {
    state.pulledAt = t; state.pulls++; if (allDone) state.afterDone++;
    try {
      const got = await pullDay({ apiKey: env.CBBD_API_KEY, day: date, teams: dataset.teams, players: dataset.players });
      if (got.games >= gamesIn(official)) official = got.lines;
      state.have = gamesIn(official); pulled = true;
    } catch (err) { console.error(`stats API pull failed: ${err.message}`); }
  }

  // ESPN: every game in progress, and every finished game with no final lines yet.
  const targets = liveGames(slate, [...official, ...espnOld], dataset.teams, state.fetched, MAX_LIVE_READS, t);
  const fresh = {}; let failed = 0;
  if (targets.length) {
    const index = playerIndex(dataset.players), queue = [...targets];
    const worker = async () => {
      for (let g = queue.shift(); g; g = queue.shift()) {
        try { fresh[g.id] = espnLines(await fetchSummary(g.id), g, dataset.teams, index); state.fetched[g.id] = t; }
        catch (err) { failed++; }
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
  }

  const lines = mergeLines(official, espnOld, fresh, slate, dataset.teams);
  const settled = lines.filter(l => !l.live);
  if (pulled || targets.length || sig !== state.sig) {
    const updatedAt = now.toISOString();
    // On record for every game: when it was first seen final and when its box score arrived.
    const timing = trackTiming(day.timing || {}, slate, settled, dataset.teams, updatedAt);
    day = { ...day, date, games: gamesIn(settled), lines, slate, updatedAt, timing };
    await env.DATA.put(DAY_KEY + date, JSON.stringify(day), { expirationTtl: DAY_TTL });
  }
  const newDay = lines.length > 0 && !(dataset.meta.dailyDates || []).includes(date);
  if ((pulled && official.length) || newDay) {
    // Keep the copy that ships with the dataset pointing at the newest day that has final lines.
    if (pulled && official.length && (!dataset.daily || dataset.daily.date <= date)) dataset.daily = { ...day, lines: settled };
    dataset.meta.dailyDates = [...new Set([date, ...(dataset.meta.dailyDates || [])])].sort().reverse();
    dataset.meta.liveAt = day.updatedAt;
    await env.DATA.put(KEY, JSON.stringify(dataset));
    if (pulled) await rebuildDist(env, dataset);
  }
  // A finished game with no box score from either source after 20 minutes is worth a look.
  const late = Object.entries(day.timing || {}).filter(([, g]) => !g.lines && !g.alerted && t - Date.parse(g.final) > LATE_MS);
  if (late.length) {
    for (const [, g] of late) g.alerted = true;
    await env.DATA.put(DAY_KEY + date, JSON.stringify(day), { expirationTtl: DAY_TTL });
    await notify(env, 'Glassbox: box score missing', `Final for 20+ minutes with no box score: ${late.map(([, g]) => g.name).join('; ')}`);
  }
  state.sig = sig;
  const pending = liveGames(slate, lines, dataset.teams).some(g => g.state === 'post');
  state.nextAt = nextCheck(slate, pending, t);
  await saveState();
  const liveNow = playing.filter(g => g.state === 'in').length;
  if (pulled || targets.length) console.log(`live ${date}: ${liveNow} in progress, ${finals}/${playing.length} final, ESPN read ${targets.length} (${failed} failed), stats API pulled=${pulled} (${state.pulls} today), ${lines.length} lines`);
  return { date, inProgress: liveNow, finals, total: playing.length, espnReads: targets.length, espnFailed: failed, pulled, pullsToday: state.pulls, lines: lines.length };
}

// Phone alert through ntfy (the NTFY_TOPIC secret). Never throws; does nothing without a topic.
async function notify(env, title, message) {
  const click = 'https://glassboxhoops.com/';
  if ((await sendPush(env, { title, message, click }).catch(() => ({ accepted: 0 }))).accepted) return true;   // straight to the phone
  const topic = String(env.NTFY_TOPIC || '').trim();
  if (!topic) return false;
  try {
    // ntfy's free quota is counted per sending address, and Cloudflare's are shared with everyone
    // else's Workers, so about 4 pushes in 10 are refused with HTTP 429 (measured 2027-01-01; an
    // access token does not change it on the free plan). Each attempt leaves from a different
    // address, so a refused push is simply tried again.
    const token = String(env.NTFY_TOKEN || '').trim();
    let status = 0;
    for (let i = 0; i < 2; i++) {
      if (i) await new Promise(r => setTimeout(r, 300));
      const res = await fetch(`https://ntfy.sh/${topic}`, { method: 'POST', body: message,
        headers: { Title: title.replace(/[^\x20-\x7e]/g, ''), Priority: 'high', Tags: 'basketball', Click: 'https://glassboxhoops.com/',
          ...(token ? { Authorization: `Bearer ${token}` } : {}) } }).catch(() => null);
      if (res && res.ok) return true;
      status = res ? res.status : 0;
      if (res && status !== 429 && status < 500) break;
    }
    // Refused from here: leave it for the GitHub Actions relay (src/outbox.js), which sends within minutes.
    await queuePush(env, { title, message, click: 'https://glassboxhoops.com/' });
    console.log(`ntfy refused the alert "${title}" (HTTP ${status}); queued for the relay`);
    return true;
  } catch { return false; }
}
// A failing job is reported once an hour at most, and only when the message changes.
async function reportFailure(env, job, err) {
  console.error(`${job} failed`, err);
  const key = `alert:${job}`, msg = String((err && err.message) || err);
  if ((await env.DATA.get(key)) === msg) return;
  await env.DATA.put(key, msg, { expirationTtl: 3600 });
  await notify(env, `Glassbox: ${job} failed`, msg);
}

async function loadDay(env, dataset, date) {
  const want = isDate(date) ? date : (dataset.meta.dailyDates || [])[0] || (dataset.daily && dataset.daily.date);
  if (!want) return null;
  return (await env.DATA.get(DAY_KEY + want, 'json')) || (dataset.daily && dataset.daily.date === want ? dataset.daily : null);
}

// One game day, rated. ?date=YYYY-MM-DD (default: most recent), ?conf=a10,mwc,big-east,
// ?confgames=1 (conference games only), ?limit=25, ?raw=1 (unrated lines + schedule).
async function dailyRatings(env, request, url) {
  const dataset = JSON.parse(await loadDataset(env, request));
  const dates = dataset.meta.dailyDates || (dataset.daily ? [dataset.daily.date] : []);
  const date = url.searchParams.get('date');
  const day = date && !isDate(date) ? null : await loadDay(env, dataset, date);
  if (!day) return json({ error: 'no games stored for that date', dates }, { status: 404 });
  const fresh = { headers: { 'cache-control': 'public, max-age=20' } };
  const dist = await env.DATA.get(DIST_KEY, 'json');
  const distOk = dist && dist.season === dataset.meta.season;
  if (url.searchParams.get('raw') === '1') {
    // pct: each line's season percentile under the published formula, keyed "gameId:playerId".
    const pct = {};
    if (distOk) for (const l of rateDay(day, dataset.teams)) pct[`${l.gameId}:${l.id}`] = percentile(dist.conf[l.conf], l.rating);
    return json({ ...day, dates, pct }, fresh);
  }
  const asked = url.searchParams.get('conf') || '';
  const confs = resolveConfs(asked, dataset.teams);
  if (asked && !confs.length) {
    return json({ error: `unknown conference "${asked}"`, conferences: [...new Set(dataset.teams.map(t => t.conf))].sort() }, { status: 400 });
  }
  const cg = url.searchParams.get('confgames') === '1';
  const { games, ...status } = dayStatus(day, dataset.teams, confs, cg);
  const lines = filterLines(rateDay(day, dataset.teams), confs, cg);
  lines.forEach((l, i) => { l.rank = i + 1; });
  // pct: share of the player's conference's performances this season (10+ min) this line beats.
  if (distOk) for (const l of lines) l.pct = percentile(dist.conf[l.conf], l.rating);
  const limit = Math.max(1, Math.min(2000, +url.searchParams.get('limit') || 2000));
  return json({ date: day.date, conferences: confs, conferenceGamesOnly: cg, status, updatedAt: day.updatedAt || dataset.meta.updatedAt,
    dates, formula: GAME,
    percentile: distOk ? { definition: 'share of the conference\'s Game ratings this season (10+ minutes) that this line beats',
      updatedAt: dist.updatedAt, days: dist.days, pool: Object.fromEntries(confs.length ? confs.map(c => [c, dist.sizes[c] || 0]) : Object.entries(dist.sizes)) } : null,
    lines: lines.slice(0, limit) }, fresh);
}

// How long box scores took on one game day: /api/timing?date=YYYY-MM-DD (default: the newest day).
// "final" is when a 20-minute check first saw the game finished, "lines" when its box score was in.
async function timingReport(env, request, url) {
  const dataset = JSON.parse(await loadDataset(env, request));
  const date = url.searchParams.get('date');
  const day = date && !isDate(date) ? null : await loadDay(env, dataset, date);
  if (!day) return json({ error: 'no games stored for that date' }, { status: 404 });
  const conf = new Map(dataset.teams.map(t => [t.id, t.conf]));
  const slate = new Map((day.slate || []).map(g => [g.id, g]));
  const games = Object.entries(day.timing || {}).map(([id, t]) => {
    const g = slate.get(id);
    return { game: t.name, conferences: g ? [...new Set([conf.get(g.home.id), conf.get(g.away.id)].filter(Boolean))] : [],
      final: t.final, lines: t.lines || null, waitMinutes: t.lines ? Math.round((Date.parse(t.lines) - Date.parse(t.final)) / 60e3) : null };
  }).sort((a, b) => (a.final < b.final ? -1 : 1));
  const waits = games.map(g => g.waitMinutes).filter(v => v !== null).sort((a, b) => a - b);
  const live = await env.DATA.get(LIVE_KEY + day.date, 'json');
  return json({ date: day.date, note: 'Times are when a 20-minute check noticed, so a wait of 0 means the box score was already there at the check that first saw the final.',
    status: dayStatus(day, dataset.teams), boxScorePulls: live ? live.pulls : null,
    waitMinutes: waits.length ? { median: waits[waits.length >> 1], longest: waits.at(-1), games: waits.length } : null,
    stillWaiting: games.filter(g => !g.lines).map(g => g.game), games }, { headers: { 'cache-control': 'public, max-age=60' } });
}

// Atom feed of finished days: /feed/a10.xml, /feed/a10+mwc+big-east.xml, /feed/all.xml.
// A day appears once every game for those conferences is final, so a feed reader is the subscription.
const xml = s => String(s ?? '').replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
async function feed(env, request, url) {
  const slug = decodeURIComponent(url.pathname.slice('/feed/'.length)).replace(/\.(xml|atom)$/i, '');
  const dataset = JSON.parse(await loadDataset(env, request));
  const confs = confKey(slug) === 'all' ? [] : resolveConfs(slug, dataset.teams);
  if (confKey(slug) !== 'all' && !confs.length) return new Response('Unknown conference', { status: 404 });
  const site = url.origin, self = `${site}${url.pathname}`;
  const entries = [];
  for (const date of (dataset.meta.dailyDates || []).slice(0, 10)) {
    const day = await loadDay(env, dataset, date);
    if (!day) continue;
    const status = dayStatus(day, dataset.teams, confs);
    if (!status.complete) continue;                               // wait until those conferences are done
    const rows = filterLines(rateDay(day, dataset.teams), confs);
    if (!rows.length || rows.some(l => l.live)) continue;
    const link = `${site}/#/daily?d=${date}${confs.length ? '&c=' + encodeURIComponent(confs.join(',')) : ''}`;
    const items = rows.slice(0, 10).map(l => `<li><b>${xml(l.name)}</b>, ${xml(l.team)}: ${l.pts} pts, ${l.reb} reb, ${l.ast} ast, ${xml(lineResult(l))} (Game rating ${l.rating})</li>`).join('');
    entries.push(`<entry><title>${xml(`Top performers in ${confLabel(confs)}, ${prettyDay(date)}`)}</title>
<id>${xml(`${self}#${date}`)}</id><link href="${xml(link)}"/><updated>${xml(day.updatedAt || `${date}T23:59:00Z`)}</updated>
<summary>${xml(performersText(rows, { date, confs, n: 5 }))}</summary>
<content type="html">${xml(`<ol>${items}</ol><p><a href="${xml(link)}">Full list and the arithmetic behind each rating</a></p>`)}</content></entry>`);
  }
  const body = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>${xml(`Glassbox Hoops: top performers in ${confLabel(confs)}`)}</title>
<id>${xml(self)}</id><link rel="self" href="${xml(self)}"/><link href="${xml(site)}/"/>
<updated>${xml(dataset.meta.liveAt || dataset.meta.updatedAt || new Date().toISOString())}</updated>
<author><name>Glassbox Hoops</name></author>
${entries.join('\n')}
</feed>`;
  return new Response(body, { headers: { 'content-type': 'application/atom+xml; charset=utf-8', 'cache-control': 'public, max-age=300' } });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // One address: https on the bare domain.
    if (url.hostname === `www.${HOST}` || (url.hostname === HOST && url.protocol === 'http:')) {
      url.hostname = HOST; url.protocol = 'https:';
      return Response.redirect(url.toString(), 301);
    }
    // Public API and feed answers are kept at the edge for as long as their cache-control says,
    // so a burst of readers (or a bot asking every minute) does not redo the same arithmetic.
    const cacheable = request.method === 'GET' && (url.pathname.startsWith('/api/') || url.pathname.startsWith('/feed/'));
    const cache = cacheable && typeof caches !== 'undefined' ? caches.default : null;
    if (cache) { const hit = await cache.match(request); if (hit) return hit; }
    const res = await this.route(request, env, url);
    if (cache && res.status === 200 && /max-age=[1-9]/.test(res.headers.get('cache-control') || '')) ctx.waitUntil(cache.put(request, res.clone()));
    return res;
  },
  async route(request, env, url) {
    try {
      if (url.pathname === '/api/hit') {   // a visitor arrived from a tagged link in a reply (the A/B outcome)
        const tag = url.searchParams.get('r') || '';
        if (/^[ab][0-9a-z]{5}$/.test(tag)) {
          const at = new Date().toISOString();
          await env.DATA.put(`hit:${at}:${tag}:${crypto.randomUUID().slice(0, 6)}`, JSON.stringify({ at, tag }));
        }
        return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
      }
      if (url.pathname.startsWith('/api/push/')) {
        const noStore = { headers: { 'cache-control': 'no-store' } };
        if (url.pathname === '/api/push/ack') return json({ ok: await ackPush(env, url.searchParams.get('id')) }, noStore);
        const key = await env.DATA.get('push:key');
        if (!key || url.searchParams.get('k') !== key) return json({ error: 'this link is not valid or has expired' }, { status: 403, ...noStore });
        if (url.pathname === '/api/push/setup') return setupPage(key, env.VAPID_PUBLIC);
        if (url.pathname === '/api/push/subscribe' && request.method === 'POST') {
          if (!(await saveSubscription(env, await request.json().catch(() => null)))) return json({ error: 'not a subscription' }, { status: 400, ...noStore });
          const test = await sendPush(env, { title: 'Glassbox can reach this phone', message: 'Reply drafts and alerts will arrive like this one.', click: 'https://glassboxhoops.com/' });
          return json({ ok: true, devices: await subscriptionCount(env), test }, noStore);
        }
        return json({ error: 'not found' }, { status: 404, ...noStore });
      }
      if (url.pathname === '/api/x/connect') return await xConnect(env, url);      // phone sign-in for the bots' X account
      if (url.pathname === '/api/x/callback') return await xCallback(env, url);
      if (url.pathname === '/api/dataset') return json(await loadDataset(env, request));
      if (url.pathname === '/api/formula') return json({ components: COMPONENTS, defaults: DEFAULTS, game: GAME, source: '/formula.js' });
      if (url.pathname === '/api/daily') return await dailyRatings(env, request, url);
      if (url.pathname === '/api/timing') return await timingReport(env, request, url);
      if (url.pathname === '/api/bracket') {   // ?team=<id> adds that team's game-by-game WAB
        const dataset = JSON.parse(await loadDataset(env, request));
        const b = computeBracket(dataset);
        if (!b) return json({ error: 'no game results stored yet' }, { status: 404 });
        const want = url.searchParams.get('team');
        const slim = t => ({ rank: t.rank, id: t.id, team: t.name, conf: t.conf, wins: t.wins, losses: t.losses, wab: Math.round(t.wab * 100) / 100,
          adjNet: t.adjNet, netRank: t.netRank, confRecord: `${t.confWins}-${t.confLosses}`, bid: t.bid, seed: t.seed, playIn: t.playIn,
          ...(want && String(t.id) === want ? { games: t.games } : {}) });
        const name = id => b.teams.find(t => t.id === id).name;
        return json({ through: dataset.meta.updatedAt, settings: BRACKET, bubble: b.bubble, games: b.games, autoBids: b.autoBids, atLargeBids: b.atLargeBids,
          lastFourByes: b.lastFourByes.map(name), lastFourIn: b.lastFourIn.map(name), firstFourOut: b.firstFourOut.map(name), nextFourOut: b.nextFourOut.map(name),
          bidsByConference: b.byConf, field: b.field.map(slim), teams: b.teams.map(slim) });
      }
      if (url.pathname.startsWith('/feed/')) return await feed(env, request, url);
      if (url.pathname === '/api/ratings' || url.pathname === '/api/ratings.csv') {
        const dataset = JSON.parse(await loadDataset(env, request));
        const r = computeRatings(dataset, settingsFromQuery(url));
        if (url.pathname.endsWith('.csv')) {
          return new Response(playersCsv(r), { headers: { 'content-type': 'text/csv; charset=utf-8',
            'content-disposition': 'attachment; filename="glassbox-player-ratings.csv"', 'cache-control': 'public, max-age=300' } });
        }
        return json({ meta: dataset.meta, settings: r.settings, distributions: r.dist, players: r.players, teams: r.teams });
      }
      if (url.pathname.startsWith('/api/outbox') && request.method === 'POST') {
        const noStore = { headers: { 'cache-control': 'no-store' } };
        const bearer = (request.headers.get('authorization') || '').replace(/^Bearer /i, '');
        if (url.pathname === '/api/outbox') {   // the bots hand over a push that ntfy refused
          if (!env.OUTBOX_KEY || bearer !== env.OUTBOX_KEY) return json({ error: 'unauthorized' }, { status: 401, ...noStore });
          const item = await request.json().catch(() => null);
          if (!item || !item.title || !item.message) return json({ error: 'title and message are required' }, { status: 400, ...noStore });
          // Straight to the phone if it has subscribed; otherwise queue it for ntfy (retried every minute, and by GitHub).
          const pushed = await sendPush(env, item).catch(() => ({ accepted: 0 }));
          if (pushed.accepted) return json({ pushed: pushed.accepted, id: pushed.id }, noStore);
          await queuePush(env, item);
          return json({ queued: true }, noStore);
        }
        if (!(await verifyGithub(bearer))) return json({ error: 'unauthorized' }, { status: 401, ...noStore });
        if (url.pathname === '/api/outbox/take') return json({ topic: String(env.NTFY_TOPIC || '').trim(), items: await pendingPushes(env) }, noStore);
        if (url.pathname === '/api/outbox/done') { await donePushes(env, ((await request.json().catch(() => ({}))).ids || [])); return json({ ok: true }, noStore); }
        return json({ error: 'not found' }, { status: 404, ...noStore });
      }
      if (url.pathname.startsWith('/api/admin/') && request.method === 'POST') {
        if (!env.ADMIN_TOKEN || request.headers.get('authorization') !== `Bearer ${env.ADMIN_TOKEN}`) {
          return json({ error: 'unauthorized' }, { status: 401, headers: { 'cache-control': 'no-store' } });
        }
        const noStore = { headers: { 'cache-control': 'no-store' } };
        if (url.pathname === '/api/admin/refresh') {
          const days = Math.max(1, Math.min(14, +url.searchParams.get('days') || 3));   // ?days=7 to backfill
          const meta = await refresh(env, days);
          return json({ ...meta, live: await liveTick(env) }, noStore);
        }
        if (url.pathname === '/api/admin/live') return json(await liveTick(env), noStore);
        if (url.pathname === '/api/admin/backfill') {   // ?from=2026-11-03&to=2026-12-31
          const from = url.searchParams.get('from'), to = url.searchParams.get('to') || gameDay(new Date());
          if (!isDate(from) || !isDate(to) || from > to || (Date.parse(to) - Date.parse(from)) / 864e5 > 200) {
            return json({ error: 'need from/to as YYYY-MM-DD, at most 200 days apart' }, { status: 400, ...noStore });
          }
          return json(await backfill(env, from, to), noStore);
        }
      }
      if (url.pathname.startsWith('/api/')) return json({ error: 'not found' }, { status: 404 });
    } catch (err) {
      console.error(err);
      return json({ error: String(err.message || err) }, { status: 500, headers: { 'cache-control': 'no-store' } });
    }
    return env.ASSETS.fetch(request);
  },
  async scheduled(event, env, ctx) {
    const nightly = event.cron === NIGHTLY;
    if (!nightly) ctx.waitUntil(flushPushes(env).catch(() => {}));   // queued phone pushes: try again every minute
    ctx.waitUntil((nightly ? refresh(env) : liveTick(env, new Date(event.scheduledTime || Date.now()))).catch(err => reportFailure(env, nightly ? 'nightly refresh' : 'live check', err)));
  },
};
