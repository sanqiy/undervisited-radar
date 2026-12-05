# Undervisited Radar

[![make.fun bounty](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/sanqiy/undervisited-radar/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/sanqiy/undervisited-radar/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

An offline forecaster that ranks the undervisited Roblox games most
likely to pass 100,000 total visits within 30 days, built for
[make.fun's "Undervisited Radar: Rank the Next Roblox Breakout" bounty](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
($500 in USDC).

## How to run

```sh
node main.ts
```

The program reads one snapshot from `/input/<id>.in` and writes its
answer to `/output/<id>.out` (when run locally without `/input`, it
reads the snapshot from stdin and writes the answer to stdout). It
needs Node 22 or newer, no dependencies, no network, and no files
outside its input. One snapshot (240–340 games) answers in about
0.2 seconds, far inside the 2-second cap, and two runs write identical
bytes.

The snapshot is one JSON object, `{"snapshot_date", "games": [...]}`,
each game carrying `id`, `name`, `creator`, `visits`, `favorites`,
`avg_session_min`, `days_since_release` and 14 daily visit counts.
The answer is `{"ranked": ["g123", ...]}`, at most 10 ids, each the id
of a game under 25,000 total visits, likeliest first — or an empty
list when no game looks like a breakout.

## How it works

A game breaks out when its visits plus its next 30 days' visits reach
100,000, so from under 25,000 visits it needs roughly 2,500–3,300
visits a day, sustained, for a month. The games that do that are not
the ones with the most visits today: they are young, still-accelerating
growers whose daily visits climb steeply, whose last days run well
above their first week, and whose players stick around (high
favorites share, long sessions). Games released more than 60 days ago
never broke out in the practice set (0 of 872), and one-day launches
with no history behind them usually fizzle, however big their single
day looks.

Those observations are a logistic model over 20 per-game features
(log-linear growth slope over all active days and over the last 7,
recent level, acceleration, favorites share, session length, age,
volatility, fit quality, current-vs-lifetime pace, and more), fitted
on the competition's 12 public practice snapshots (2,325 eligible
games, 68 breakouts) and validated leave-one-snapshot-out. Games are
ranked by predicted breakout probability; only games at p ≥ 0.35 are
listed, at most 10, so a quiet week yields a short, high-confidence
list instead of ten guesses, and a week with no plausible grower
yields an empty list — the only passing answer when nothing breaks
out. The 0.35 cutoff is set by the scoring rule, which takes credit
away for every wrong pick: on the 13 public examples it lifts the
pass count from 7 to 9 (at the 0.25 bar) and the summed score from
5.53 to 6.49; above 0.35 the sponsor's example itself drops out
(g114 sits below 0.40).

## Results

On the 13 public examples the program passes 9 (the sponsor's
example plus p02, p03, p05, p06, p07, p08, p09 and p11), with a
summed score of 6.49. Leave-one-snapshot-out validation (model refit
without each week): 8 of 9 breakout weeks pass at the 0.2 bar, 6 at
0.4 and 3 at 0.6. On the sponsor's example the program answers
exactly `{"ranked": ["g114"]}` (score 1.0). The full-fit scores on
the practice set, at the 0.35 listing bar, are:

| case | breakouts | score |
|---|---:|---:|
| ex1 | 1 | 1.000 |
| p01 | 2 | 0.000 |
| p02 | 2 | 0.613 |
| p03 | 3 | 0.469 |
| p04 | 5 | 0.384 |
| p05 | 4 | 0.637 |
| p06 | 7 | 0.638 |
| p07 | 15 | 0.422 |
| p08 | 14 | 0.801 |
| p09 | 16 | 0.523 |
| p10 | 0 | 0.000 |
| p11 | 0 | 1.000 |
| p12 | 0 | 0.000 |

Two of the three no-breakout weeks (p10, p12) score 0 because the
program lists one strong grower there instead of an empty list; p11
passes with an empty list. With 15 breakout weeks against 2 quiet
ones in the hidden set, and no reliable signal separating the two
kinds of week, listing the best candidates is the better bet. The
quiet week p01 scores 0 as well — both its breakouts are the hard
kind (a 3-day launch whose last days decline, and a grower that only
just crossed 100,000).

## Determinism

The program never reads the clock, the environment, or the network,
and never draws a random number. Ties in predicted probability break
by game id, so the same input always produces the same bytes.
Malformed input, an empty game list, or missing fields all produce a
valid empty answer instead of a crash.
