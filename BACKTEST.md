# Backtest: two seasons of real games

**Data.** Every ESPN box score for 2024-25 and 2025-26 (12,590 games, about 400,000 player lines) from the public
`sportsdataverse/hoopR-mbb-data` repository. Offensive rating, defensive rating, usage, true shooting and
opponent-adjusted team efficiency are computed from those box scores in `backtest/prep.py`, then fed to the
site's real `public/formula.js`. Sanity check: the adjusted-efficiency top four for 2024-25 come out as Duke,
Houston, Auburn, Florida.

**Honest scope.** There is no ground truth for "how good is a player", so the tests are: does it predict games,
does it agree with expert consensus, is it stable, and is it biased.

## 1. Team ratings predict later games

Ratings built only from games before Feb 1, then used to pick every D-I game after (4,152 games, both seasons).
The points-per-rating slope and home edge are always fitted on the other season.

| Method | Winners picked | Avg miss (pts) |
|---|---|---|
| **Shipped: roster 40 / results 60** | **69.3%** | 8.91 |
| Results only (adjusted net rating) | 69.2% | 8.89 |
| Roster 20 / results 80 | 69.3% | 8.89 |
| Roster only (player ratings alone) | 68.0% | 9.08 |
| Win-loss record | 67.0% | 9.31 |
| Always pick the home team | 60.1% | — |

Read it straight: Team OVR beats record and home court, and is level with plain adjusted efficiency. With ~4,000
games the margin of error is about ±0.7 points, so the roster part neither helps nor hurts prediction. It is kept
because it makes early-season ratings less jumpy and ties team OVR to the player ratings. Player ratings alone
pick 68.0% of games, which is the best evidence the player formula measures something real.

## 2. The first player formula was biased toward big men — fixed

The first formula (eight separate inputs, everyone compared to all of D-I) failed this test:

| | First formula | **Shipped** |
|---|---|---|
| Guards' share of the top 100 (they are 61% of regulars) | 31% | **55%** |
| Average OVR, guards vs forwards/centers | 63.1 vs 67.9 | **64.7 vs 65.5** |
| Players under 10 ppg in the top 100 | 47 | **22** |
| AP All-Americans (30 over two years) ranked in the top 100 | 23 | **28** |
| AP All-Americans ranked in the top 50 | 15 | **20** |
| Median national rank of an AP All-American | 51.5 | **35.5** |
| Games picked by player ratings alone | 67.9% | 68.0% |
| First half vs second half of season, same player (correlation) | 0.62 | 0.58 |
| Year to year, same player (correlation, 1,489 returners) | 0.67 | 0.62 |

Two changes, both in `formula.js`:

1. **Offensive load** replaces separate "offensive rating" and "usage" inputs: `usage × (ORtg − 90) ÷ 100`.
   Efficiency now counts in proportion to how much offense a player carries, so a 5-point-a-game finisher on a
   great team no longer outranks a star guard.
2. **Defense, rebounding and stocks are compared within position group** (guards vs forwards/centers). Raw
   rebounds and blocks mostly measure height.

The cost is real: ratings got a little less stable (0.62 → 0.58 within a season). The site has a checkbox to turn
position-relative comparison off.

## 3. Known misses (not fixed)

- **Mid-major stars rank high.** 2024-25's top ten includes players from UC San Diego, Drake, Liberty, UC Irvine
  and VCU. Schedule strength is 12% of the weight; if that looks too generous to small-conference numbers, raise
  the slider.
- **Specific All-Americans it dislikes:** Mark Sears (179th in 2024-25) and Eric Dixon (150th) — high-volume
  scorers on average defenses.
- **AP voters are not ground truth** either; they favor scorers on winning teams.
- **Defense is still mostly a team number.** Box scores cannot see individual defense.
- **Production inputs differ from backtest inputs.** The backtest computes ORtg/DRtg/usage from box scores.
  The deployed site takes those from CollegeBasketballData.com, whose definitions may differ slightly. Re-run
  this backtest on that feed once the key exists.

## Reproduce

    git clone --depth 1 --filter=blob:none https://github.com/sportsdataverse/hoopR-mbb-data ../hoopR-mbb-data
    pip install pandas pyarrow numpy
    cd backtest
    HOOPR_DIR=../../hoopR-mbb-data python prep.py     # builds data/*.json from raw box scores
    node run.mjs                                      # runs public/formula.js over them
    python evaluate.py                                # prints every number above

`backtest/formula_v1.js` is the first formula, kept only for the comparison. `backtest/snapshot.py` builds a
current-season dataset from the same source.

## Production data check (2026-12-31)

The backtest builds its inputs from ESPN box scores; the live site takes them from CollegeBasketballData.com.
On 2026-12-31 both were run through the same formula for the 2026-27 season to date
(`backtest/snapshot.py` against the night's production pull; 5,336 of 5,361 players matched).

| Among 3,075 regulars (10+ minutes per team game in both) | Result |
|---|---|
| OVR rank correlation (Spearman) | 0.971 |
| Mean absolute OVR difference | 1.88 |
| Top 25 shared | 23 |
| Top 100 shared | 83 |
| Team OVR rank correlation | 0.988 |
| Player inputs (Pearson): ORtg / DRtg / usage / TS% | 0.991 / 0.975 / 0.998 / 0.995 |
| Team adjusted net rating (Pearson) | 0.993 |
| Team schedule strength (Pearson) | 0.671 |

Schedule strength was the one input that disagreed: production's average was -6.7 where the snapshot's is 0, and
it led eight of the ten largest player disagreements (production lower by 9-11 OVR, e.g. Central Arkansas,
Portland State, Montana State, Western Carolina). That comparison was made while a third of production positions
were blank; filling them from ESPN moved the average regular by 0.41 OVR.

## Schedule strength fixed (2027-01-01)

**Cause, now verified.** Production defined schedule strength as adjusted net rating minus the stats API's raw
net rating. The API's raw number counts games against teams outside Division I; rebuilding it from the stored
box scores with those games in reproduces it (r = 0.999), and taking them out moves it by 7.3 points on average.
Every non-D-I blowout made a schedule look weaker:

| Non-D-I games played | Teams | Old schedule strength, average |
|---|---|---|
| 0 | 101 | -0.6 |
| 1 | 68 | -4.9 |
| 2 | 99 | -8.8 |
| 3 | 69 | -11.8 |
| 4 | 28 | -12.3 |

**Fix.** Schedule strength is now the average adjusted net rating of the Division I opponents a team has
played, computed in `scheduleStrength` (`src/ingest.js`) from the stored game days; non-D-I games are left
out. It costs no extra API calls. This is the same quantity the backtest always used: in `prep.py`'s additive
adjustment, "adjusted minus raw, D-I games only" is the average opponent rating (plus a home-court term), so the
two-season results above stand and were not rerun. `formula.js` changed only in the help text for the component.

Checked against the ESPN snapshot rebuilt through 2026-12-31 (365 teams, 3,082 regulars matched by name and team):

| | Old (adjusted − API raw) | Adjusted − raw, D-I games only | **Shipped: average D-I opponent** |
|---|---|---|---|
| Team schedule strength vs snapshot (Pearson) | 0.690 | 0.761 | **0.981** |
| Average across teams (snapshot: −0.05) | −6.66 | 0.66 | **0.40** |
| Player OVR rank correlation (Spearman) | 0.979 | 0.983 | **0.992** |
| Mean absolute OVR difference | 1.59 | 1.47 | **0.84** |
| Top 25 shared / top 100 shared | 23 / 87 | 23 / 87 | **24 / 95** |

Adding a home/away term to each opponent (±2.8) scored the same (0.987, 0.992, 0.85), so it was left out.
The middle column shows why simply removing non-D-I games from the old definition was not enough: the API's
adjusted rating is not a plain additive adjustment, so "adjusted minus raw" is only loosely a schedule measure.

Not tested: a season start. Schedule strength needs every game day in storage; the nightly job reports
"team-games stored of played" (`meta.sos` in `/api/dataset`) so a gap shows. On 2027-01-01 all 365 teams'
stored games matched the API's game counts exactly.

## Game rating backtest (2027-01-01)

`node backtest/game.mjs` pulls every stored game day from the live site and prints every number here.
Data: 58 game days (Nov 1 – Dec 31, 2026), 58,276 lines, 44,814 with 10+ minutes; 5,874 of those against
non-Division-I opponents. Opponent ratings are the Jan 1 adjusted net ratings, which include these games.

### The problem, and the fix

The first version added a flat 0.15 × the opponent's adjusted net rating to Game Score. That is the classic
mistake of paying a player for his schedule: the number was picked by eye, it gave a 12-minute reserve the same
credit for facing a top team as a 36-minute starter, and it ignored home court. The backtest showed it
overpaid: the same player's rating still rose with opponent strength (54.0 against opponents under −10, 58.7
against opponents over +10).

The fix is the Wins Above Bubble idea on one box-score line: **judge the line against what an average Division I
player would be expected to do against that opponent, in that building, in those minutes.** It is arithmetic,
not a fitted weight:

    matchup  = opponent's adjusted net rating × 70 possessions ÷ 100, + 3 on the road, − 3 at home   (team points)
    adjusted = Game Score + matchup × minutes ÷ 200                                                  (his fifth of it)

A net rating is points per 100 possessions, a game is 70 possessions, five players share the floor, and home
court is worth about 3 points. An opponent outside Division I is counted as −50.

### Does the arithmetic match the games?

Each player compared only with himself (3,554 players, 37,635 lines against D-I opponents):

| Assumed, not fitted | Measured |
|---|---|
| 70 possessions a game | 70.1 |
| A player carries one fifth of the matchup for his minutes (0.140 Game Score per net point per 40 minutes) | 0.142 per 40 minutes; 0.85 of a full share when minutes are weighted |
| Home court: 3 points a side | 2.99 |
| Non-D-I opponent: −50 | −57 by final margin (585 games); the same player's adjusted score is 0.11 lower in non-D-I games, where 0 is exact |

| Same lines, three versions | Game Score alone | First version (flat 0.15) | **Shipped** |
|---|---|---|---|
| Left over per point of opponent net, all players | −0.074 | +0.076 | **+0.006** |
| … players averaging 28+ minutes / under 20 | −0.091 / −0.052 | +0.059 / +0.098 | **+0.013 / +0.006** |
| Same player, home minus away (Game Score) | +0.73 | +0.73 | **0.00** |
| Same player, non-D-I games minus D-I games | +3.50 | −0.91 | **−0.11** |
| Average rating by opponent net: under −10 / −10–0 / 0–10 / 10+ | 58.1 / 57.1 / 55.9 / 54.0 | 54.0 / 55.8 / 56.9 / 58.7 | **55.7 / 56.3 / 56.5 / 56.8** |
| Nightly top 10s against non-D-I opponents (13% of lines) | 16.1% | 4.6% | **5.0%** |
| A player's average before Nov 29 vs after (r, 2,722 players) | 0.635 | 0.679 | **0.670** |

The shipped version changes about one name in twelve on a nightly top 10 compared with the first version. Its
first-half/second-half correlation is a shade lower than the first version's because the first version carried a
schedule bonus that repeats from month to month; that is the bias, not signal.

### Also checked

- **It measures something.** A player's average Game rating correlates 0.83 with his season OVR (3,090 players,
  6+ games), though the two formulas share nothing but the box score.
- **The ceiling is rarely hit.** 48 lines at 99 in 54 full nights; the median night has one.
- **Guards** average the same as forwards/centers (56.2 vs 55.8) but are 60% of lines and 69% of nightly top 10s:
  Game Score rewards scoring volume.
- **Winners** are 75% of nightly top 10s.

### Known limits, not changed

1. **Offense and defense are lumped together.** Split by side, a player's Game Score moves 0.25 per point of the
   opponent's adjusted *defense* and only 0.06 per point of its offense (per 40 minutes); the formula's net rating
   treats them equally (0.14 each). It balances out on average, but a line against an elite defense with a poor
   offense is slightly under-credited. Using the two sides separately would need two fitted weights.
2. **A Game rating reads about nine points lower than a season OVR.** Lines with 10+ minutes average 56.0
   (SD 10.3) where season OVR is built to average 65 (SD 11), and the tier names are shared: 31% of such lines
   are labelled "Fringe" against 8% of season ratings, and 0.9% "Elite" against 3.2%. Raising the base to 54 would
   match the averages but put four lines a night at the 99 ceiling instead of one.
3. **Game Score's own weights are untested.** There is no ground truth for a single game, so this backtest only
   shows the adjustment around it is consistent.
