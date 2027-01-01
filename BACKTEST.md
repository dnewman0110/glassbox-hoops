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

Schedule strength is the one input that disagrees. Production's average is -6.7 where the snapshot's is 0, and it
leads eight of the ten largest player disagreements (production lower by 9-11 OVR, e.g. Central Arkansas,
Portland State, Montana State, Western Carolina). The likely cause, not verified, is that the API's raw net rating
counts games against non-Division-I opponents and the backtest does not. That comparison was made while a third
of production positions were blank; filling them from ESPN moved the average regular by 0.41 OVR.

The single-game "Game rating" on the top-performers page is not part of this backtest. Its constants were chosen
from one week of box-score lines and have not been scored against anything.
