import test from 'node:test';
import assert from 'node:assert/strict';
import { coveredBy, espnLines, liveGames, mergeLines, nextCheck, playerIndex } from '../src/ingest.js';
import { rateDay } from '../public/formula.js';
import { lineResult } from '../public/shared.js';

const teams = [
  { id: 1, espn: '101', name: 'Alpha', conf: 'A-10', adjNet: 5 },
  { id: 2, espn: '102', name: 'Beta', conf: 'A-10', adjNet: -5 },
  { id: 3, espn: '103', name: 'Gamma', conf: 'MAAC', adjNet: 0 },
];
const players = [{ id: 11, espn: '9011', name: 'Al One', teamId: 1, pos: 'G' }, { id: 21, name: 'Bé Two', teamId: 2, pos: 'F' }];
const KEYS = ['minutes', 'points', 'fieldGoalsMade-fieldGoalsAttempted', 'threePointFieldGoalsMade-threePointFieldGoalsAttempted',
  'freeThrowsMade-freeThrowsAttempted', 'rebounds', 'assists', 'turnovers', 'steals', 'blocks', 'offensiveRebounds', 'defensiveRebounds', 'fouls'];
const ath = (id, name, stats, extra = {}) => ({ athlete: { id, displayName: name, position: { abbreviation: 'G' } }, starter: true, didNotPlay: false, stats, ...extra });
const summary = (completed, homeId = '101', awayId = '102') => ({
  header: { competitions: [{ neutralSite: false, status: { type: { completed } },
    competitors: [{ id: homeId, homeAway: 'home', score: '40' }, { id: awayId, homeAway: 'away', score: '35' }] }] },
  boxscore: { players: [
    { team: { id: homeId }, statistics: [{ keys: KEYS, athletes: [
      ath('9011', 'Al One', ['18', '12', '5-9', '1-3', '1-2', '4', '3', '1', '2', '0', '1', '3', '2']),
      ath('9012', 'New Guy', ['0', '0', '0-0', '0-0', '0-0', '0', '0', '0', '0', '0', '0', '0', '0']),
      ath('9013', 'Sat Out', [], { didNotPlay: true })] }] },
    { team: { id: awayId }, statistics: [{ keys: KEYS, athletes: [ath('9021', 'Be Two', ['20', '9', '4-10', '0-2', '1-1', '6', '1', '2', '0', '1', '2', '4', '3'])] }] },
  ] },
});
const game = (id, state, home = 1, away = 2) => ({ id, state, start: '2027-01-02T00:00Z', detail: state === 'in' ? '12:31 - 2nd' : 'Final', cg: true,
  home: { id: home, name: 'Alpha', pts: 40 }, away: { id: away, name: 'Beta', pts: 35 } });

test('live lines: an ESPN summary becomes box-score lines matched to our players, flagged live until the game is over', () => {
  const lines = espnLines(summary(false), game('77', 'in'), teams, playerIndex(players));
  assert.equal(lines.length, 2);                      // 0 minutes and did-not-play are left out
  const al = lines[0], be = lines[1];
  assert.deepEqual([al.id, al.teamId, al.oppId, al.site, al.teamPts, al.oppPts, al.gameId], [11, 1, 2, 'h', 40, 35, 'e77']);   // matched by ESPN id
  assert.deepEqual([al.min, al.pts, al.fgm, al.fga, al.tpm, al.tpa, al.ftm, al.fta, al.orb, al.drb, al.ast, al.tov, al.stl, al.blk, al.pf],
    [18, 12, 5, 9, 1, 3, 1, 2, 1, 3, 3, 1, 2, 0, 2]);
  assert.equal(be.id, 21);                            // no ESPN id on file: matched by team and name, accents ignored
  assert.equal(be.site, 'a');
  assert.ok(lines.every(l => l.live === 1 && l.src === 'espn'));
  assert.equal(lineResult(al), '40-35 vs Beta');      // a score, no W or L yet
  const rated = rateDay({ lines }, teams);
  assert.ok(rated.every(l => l.rating >= 20 && l.rating <= 99));
  const done = espnLines(summary(true), game('77', 'post'), teams, playerIndex(players));
  assert.ok(done.every(l => !('live' in l) && l.src === 'espn'));
  assert.equal(lineResult(done[0]), 'W 40-35 vs Beta');
});

test('live lines: an opponent outside Division I gets no lines and is rated as non-D-I', () => {
  const lines = espnLines(summary(false, '101', '999'), game('78', 'in', 1, null), teams, playerIndex(players));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].oppId, 'e999');
  assert.equal(rateDay({ lines }, teams)[0].d1Opp, false);
});

test('which games to read: all in progress, finished ones until they have final lines; the stats API wins once it covers a game', () => {
  const slate = [game('1', 'in'), game('2', 'post', 3, 2), game('3', 'pre', 1, 3), game('4', 'post', 1, 3)];
  const official = [{ gameId: 500, teamId: 1, oppId: 3 }];                    // the stats API already has game 4
  assert.deepEqual(liveGames(slate, official, teams).map(g => g.id), ['2', '1']);   // finished first
  assert.equal(coveredBy(official, slate[3], teams), true);
  const espnFinal = [{ gameId: 'e2', teamId: 3, oppId: 2, src: 'espn' }];
  assert.deepEqual(liveGames(slate, [...official, ...espnFinal], teams).map(g => g.id), ['1']);
  const stillLive = [{ gameId: 'e2', teamId: 3, oppId: 2, src: 'espn', live: 1 }];
  assert.deepEqual(liveGames(slate, [...official, ...stillLive], teams).map(g => g.id), ['2', '1']);  // ESPN's box was not final yet: read again
  // a finished game just asked about waits a few minutes; a game in progress does not
  assert.deepEqual(liveGames(slate, official, teams, { 1: 1000, 2: 1000 }, 30, 1000 + 60e3).map(g => g.id), ['1']);
  // more games than one check can read: the one read longest ago goes first
  const many = [game('a', 'in'), game('b', 'in', 3, 2), game('c', 'in', 1, 3)];
  assert.deepEqual(liveGames(many, [], teams, { a: 300, b: 100, c: 200 }, 2).map(g => g.id), ['b', 'c']);
});

test('merging a day: stats-API lines replace ESPN lines for the same game, fresh reads replace old ones', () => {
  const slate = [game('1', 'in'), game('2', 'post', 3, 2)];
  const old = [{ gameId: 'e1', teamId: 1, oppId: 2, src: 'espn', live: 1, pts: 4 }, { gameId: 'e2', teamId: 3, oppId: 2, src: 'espn', pts: 9 }];
  const fresh = { 1: [{ gameId: 'e1', teamId: 1, oppId: 2, src: 'espn', live: 1, pts: 6 }], 2: [] };   // an empty read changes nothing
  const merged = mergeLines([], old, fresh, slate, teams);
  assert.deepEqual(merged.map(l => l.pts).sort(), [6, 9]);
  const official = [{ gameId: 700, teamId: 3, oppId: 2, pts: 10 }, { gameId: 700, teamId: 2, oppId: 3, pts: 8 }];
  assert.deepEqual(mergeLines(official, old, fresh, slate, teams).map(l => l.pts), [10, 8, 6]);
});

test('the live check sleeps until shortly before the next tip-off, and stays awake while anything is on or pending', () => {
  const now = Date.parse('2027-01-01T15:00:00Z');
  const pre = { state: 'pre', start: '2027-01-01T19:00Z' };
  assert.equal(nextCheck([pre], false, now), now + 20 * 60e3);                            // hours away: look again in 20 minutes
  assert.equal(nextCheck([pre], false, Date.parse('2027-01-01T18:50:00Z')), Date.parse('2027-01-01T18:58:00Z'));
  assert.equal(nextCheck([pre, { state: 'in' }], false, now), now);
  assert.equal(nextCheck([{ state: 'post' }], true, now), now);                          // a final with no box score yet
  assert.equal(nextCheck([{ state: 'post' }], false, now), now + 20 * 60e3);
  assert.equal(nextCheck([{ state: 'pre', start: '2027-01-01T14:55Z' }], false, now), now);   // late tip: keep looking
});
