# Undervisited Radar: Rank the Next Roblox Breakout

[![make.fun bounty](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/sanqiy/undervisited-radar/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/sanqiy/undervisited-radar/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

A program that reads one snapshot of Roblox game records and writes a
ranked shortlist of at most 10 game ids: the games under 25,000 total
visits most likely to pass 100,000 visits within the 30 days after the
snapshot, likeliest first.

## How it works

A logistic model fitted on the 12 public practice snapshots (2,325
eligible games, 68 breakouts; labels from the kit's reference outcomes).
For each eligible game the program computes fifteen features from its
snapshot record alone:

- **Level** — log of the spike-trimmed mean of the last 7 daily counts
  (a lone viral day is pulled down to three times the median).
- **Growth** — the log-linear slope of daily visits over the window
  (least-squares slope of log(visits + 1) against day index, over days
  with visits; pre-launch zeros carry no information).
- **Ratio** — log of the recent week's mean daily visits over the first
  week's mean.
- **Projection** — log of the projected 30-day extra visits (the level
  growing at the fitted slope, the rate decaying 2% a day) over the
  visits still needed to reach 100,000.
- **Staying power** — the log favorite share and the average session
  length, which the simulation ties to growth that lasts.
- **History and shape** — log visits, days with visits, log days since
  release, the biggest day over the median day (spike), the last day
  over the recent level, and the mean absolute day-to-day log change
  (jitter).
- **Relative features** — each game's slope, level and ratio minus the
  snapshot median of that feature, so a game is judged against its own
  week's platform, not an absolute bar.

The features are standardized with the fitted means and scales and fed
to the logistic weights, giving a breakout probability per game.

## How many to list

The number of picks adapts to the week. The expected number of
breakouts is estimated as 1.3 times the sum of the probabilities at or
above 0.05, rounded, capped at 10; the top that many games by
probability are listed. Listing extra games costs points when a week
has few breakouts, so a quiet week gets a short list and a viral week
a full one.

A week where nothing broke out is slower and weaker than any breakout
week, and it shows in the whole platform's drift: the log of total
last-day visits over total first-day visits across all games in the
snapshot. On the practice snapshots the dead weeks drift at −0.08 to
0.00 while the quietest breakout week drifts at 0.15, so a snapshot
drifting under 0.08 yields an empty list. The top probability alone
cannot make this call: dead weeks still hold games scoring up to 0.47.

## Input and output

The grader mounts one case at `/input/<id>.in` and reads the answer
from `/output/<id>.out` (stdin is closed); when run by hand the program
reads the snapshot from stdin and prints the answer. The snapshot is
one JSON object, `{"snapshot_date": ..., "games": [...]}`; the answer
is `{"ranked": ["g123", ...]}`. Malformed input, an empty snapshot, or
missing fields all yield an empty list, never a crash. The program is
deterministic: the same snapshot always yields the same bytes. Each id
appears at most once.

## Measured results

Checked on the 12 public practice snapshots plus the brief's example,
with the kit's own checker (`tests/run_all.sh`, bar 0.4 on the practice
cases, 1.0 on the example):

| case | score | | case | score |
| --- | --- | --- | --- | --- |
| ex1 | 1.000 | | p07 | 0.712 |
| p01 | 0.235 | | p08 | 0.867 |
| p02 | 0.131 | | p09 | 0.675 |
| p03 | 0.637 | | p10 | 1.000 |
| p04 | 0.433 | | p11 | 1.000 |
| p05 | 0.454 | | p12 | 1.000 |
| p06 | 0.265 | | **sum** | **8.41** |

**10 of 13 cases pass** (ex1, p03–p05, p07–p12). The three failures are
quiet weeks with only 2–7 breakouts, where one or two of the true
breakouts sit below several false positives in the ranking. The honest
out-of-sample estimate is leave-one-snapshot-out: fit on 11 snapshots,
rank the 12th — summed score 7.27 of 12, 9 of 12 passing at 0.4, so the
in-sample 8.41 is only slightly optimistic. Pooled ranking quality
(AUC) is 0.91.

Synthetic checks (`tests/synth.py`, all deterministic, exit 0): a
steady grower beats a flat and a declining game; a one-day spike is not
picked over a steady grower; empty and degenerate inputs yield empty
lists; malformed JSON and empty stdin yield an empty list with exit 0;
an all-flat snapshot yields an empty list; the 7-day example yields
`["g114"]`; a duplicated game id appears at most once, keeping the
strong grower's record.

## Limits

A few breakouts are flat at the snapshot and start rising only within
the 30 days after it, which nothing in the snapshot shows — those are
unpredictable by construction, and they cap the quiet weeks in
particular. New launches with only 2 days of history are still
sometimes overrated: their two-point slope is noisy, and the model only
partly discounts it through the history feature. The dead-week gate
rests on 12 practice weeks (dead at −0.08..0.00, quietest breakout at
0.15); a hidden week drifting between 0.00 and 0.08 would be called
dead and score 0 on that test.
