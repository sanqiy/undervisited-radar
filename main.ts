// Undervisited Radar: rank the Roblox games most likely to pass 100,000
// visits within 30 days after the snapshot.
//
// Approach: a logistic model fitted on the 12 public practice snapshots
// (2,325 eligible games, 68 breakouts; labels from the kit's reference
// outcomes). For each eligible game (under 25,000 total visits) we compute
// fifteen features from its snapshot record alone, standardize them with
// the fitted means and scales, and take the logistic probability that it
// breaks out. The features:
//
//   - level: log of the spike-trimmed mean of the last 7 daily counts
//     (a lone viral day is pulled down to three times the median);
//   - slope: the log-linear slope of daily visits over the window
//     (least-squares slope of log(visits + 1) against day index, over
//     days with visits; days before a launch carry no information);
//   - ratio: log of the recent week's mean over the first week's mean;
//   - log_proj_over_need: the log of the projected 30-day extra visits
//     (level growing at the fitted slope, the rate decaying 2% a day)
//     over the visits still needed to reach 100,000;
//   - log_visits, fav_share (log favorite share, floored), sess
//     (average session minutes), hist (days with visits), log_age
//     (log days since release), spike (log of the biggest day over the
//     median day), lastjump (log of the last day over the recent level),
//     jitter (mean absolute day-to-day log change);
//   - slope_rel, log_lvl_rel, ratio_rel: each game's slope, level and
//     ratio minus the snapshot median of that feature, so a game is
//     judged against its own week's platform, not an absolute bar.
//
// Picking: the number of picks adapts to the week. The expected number
// of breakouts is estimated as 1.3 times the sum of the probabilities
// at or above 0.05, rounded, capped at 10; the top that many games by
// probability are listed, likeliest first, each id once. Listing extra
// games costs points when a week has few breakouts, so a quiet week
// gets a short list and a viral week a full one.
//
// Nothing weeks: a week where nothing broke out is slower and weaker
// than any breakout week, and it shows in the whole platform's drift:
// the log of total last-day visits over total first-day visits across
// all games in the snapshot. On the practice snapshots the dead weeks
// drift at -0.08..0.00 while the quietest breakout week drifts at
// 0.15, so a snapshot drifting under 0.08 yields an empty list. The
// top probability alone cannot make this call: dead weeks still hold
// games scoring up to 0.47.

import * as fs from "node:fs";

const MAX_PICKS = 10;
const ELIGIBLE_VISITS = 25000;
const TARGET_VISITS = 100000;
const HORIZON_DAYS = 30;
const GROWTH_CAP = 0.5;
const GROWTH_FLOOR = -0.05;
const GROWTH_DECAY = 0.98;
const PICK_FLOOR = 0.05;
const PICK_SCALE = 1.3;
const DRIFT_GATE = 0.08;

// Logistic model fitted on the 12 public practice snapshots
// (leave-one-snapshot-out summed score 7.27 of 12, 9 of 12 cases passing
// at 0.4; fitted-on-all sum 8.41 of 13 with the brief's example).
// Features are standardized with MU/SD, then
// logit = sum(W[i] * z[i]) + BIAS.
const FEATURES = [
  "log_lvl",
  "slope",
  "ratio",
  "log_proj_over_need",
  "log_visits",
  "fav_share",
  "sess",
  "hist",
  "log_age",
  "spike",
  "lastjump",
  "jitter",
  "slope_rel",
  "log_lvl_rel",
  "ratio_rel",
] as const;
const MU = [
  4.560326, 0.015986, 1.081104, -3.090244, 8.060291, -3.11414, 13.89871,
  11.931613, 3.572775, 1.580505, 0.16719, 0.233942, 0.012785, -0.13324,
  0.933851,
];
const SD = [
  1.448601, 0.100175, 1.931331, 2.097604, 1.31499, 0.601653, 7.748136,
  4.02776, 1.581743, 2.104869, 0.66232, 0.114818, 0.096689, 1.449977,
  1.927748,
];
const W = [
  0.409775, 0.617673, 0.135281, 0.775268, -0.145706, 0.481276, 0.111571,
  0.211203, -0.114339, -0.095526, 0.321476, -0.809934, -0.045312,
  0.395793, -0.171424,
];
const BIAS = -4.656097;

interface Game {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asGame(raw: unknown): Game | null {
  if (typeof raw !== "object" || raw === null) return null;
  const g = raw as Record<string, unknown>;
  if (typeof g.id !== "string" || g.id.length === 0) return null;
  const dailyRaw = Array.isArray(g.daily_visits) ? g.daily_visits : [];
  const daily: number[] = [];
  for (const v of dailyRaw) {
    daily.push(asNumber(v, 0));
  }
  return {
    id: g.id,
    visits: asNumber(g.visits, 0),
    favorites: asNumber(g.favorites, 0),
    avg_session_min: asNumber(g.avg_session_min, 0),
    days_since_release: asNumber(g.days_since_release, 1),
    daily_visits: daily,
  };
}

// Median the way a statistics library does it: the middle value, or the
// mean of the two middle values for an even count.
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

// Mean of the values with a lone spike pulled down to three times the
// upper median, so one viral day does not set the game's level.
function trimmedMean(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  let total = 0;
  for (const v of values) {
    total += med > 0 ? Math.min(v, 3 * med) : v;
  }
  return total / values.length;
}

// Per-day log growth of daily visits: least-squares slope of
// log(visits + 1) against day index, over the days with visits.
// Days before a launch (0 visits) carry no information and are skipped.
function logSlope(daily: number[]): number {
  const points: Array<[number, number]> = [];
  for (let i = 0; i < daily.length; i++) {
    if (daily[i] > 0) points.push([i, Math.log(daily[i] + 1)]);
  }
  if (points.length < 2) return 0;
  let mx = 0;
  let my = 0;
  for (const [x, y] of points) {
    mx += x;
    my += y;
  }
  mx /= points.length;
  my /= points.length;
  let den = 0;
  let num = 0;
  for (const [x, y] of points) {
    den += (x - mx) * (x - mx);
    num += (x - mx) * (y - my);
  }
  return den === 0 ? 0 : num / den;
}

function clampGrowth(slope: number): number {
  return Math.max(GROWTH_FLOOR, Math.min(GROWTH_CAP, slope));
}

// The twelve absolute features for one game, in FEATURES order without
// the three relative ones (those need the snapshot medians first).
function absoluteFeatures(g: Game): number[] {
  const daily = g.daily_visits;
  const n = daily.length;
  let hist = 0;
  for (const v of daily) {
    if (v > 0) hist++;
  }
  const last7 = daily.slice(-7);
  const first7 = daily.slice(0, 7);
  const level = trimmedMean(last7);
  const slope = logSlope(daily);
  const meanLast =
    last7.reduce((a, b) => a + b, 0) / Math.max(last7.length, 1);
  const meanFirst =
    first7.reduce((a, b) => a + b, 0) / Math.max(first7.length, 1);
  const ratio = Math.log((meanLast + 1) / (meanFirst + 1));
  // Project the next 30 days: the level keeps growing at the fitted
  // rate, but the rate itself decays, so growth fades instead of
  // compounding forever.
  let projected = 0;
  let rate = level;
  for (let t = 0; t < HORIZON_DAYS; t++) {
    rate *= 1 + clampGrowth(slope) * Math.pow(GROWTH_DECAY, t);
    projected += rate;
  }
  const needed = Math.max(1, TARGET_VISITS - g.visits);
  const logProjOverNeed = Math.log(Math.max(projected, 1) / needed);
  const sortedDaily = [...daily].sort((a, b) => a - b);
  const medAll = n === 0 ? 0 : sortedDaily[Math.floor(n / 2)];
  const maxDaily = n === 0 ? 0 : Math.max(...daily);
  const spike = Math.log((maxDaily + 1) / (medAll + 1));
  const lastJump =
    n === 0 ? 0 : Math.log((daily[n - 1] + 1) / (level + 1));
  let jumpTotal = 0;
  let jumpCount = 0;
  for (let i = 1; i < n; i++) {
    if (daily[i] > 0 && daily[i - 1] > 0) {
      jumpTotal += Math.abs(
        Math.log((daily[i] + 1) / (daily[i - 1] + 1)),
      );
      jumpCount++;
    }
  }
  const jitter = jumpCount === 0 ? 0 : jumpTotal / jumpCount;
  return [
    Math.log(level + 1),
    slope,
    ratio,
    logProjOverNeed,
    Math.log(g.visits + 1),
    Math.log(Math.max(g.favorites / Math.max(g.visits, 1), 0.001)),
    g.avg_session_min,
    hist,
    Math.log(Math.max(g.days_since_release, 1)),
    spike,
    lastJump,
    jitter,
  ];
}

function sigmoid(x: number): number {
  const clamped = Math.max(-30, Math.min(30, x));
  return 1 / (1 + Math.exp(-clamped));
}

// Whole-platform drift: log of total last-day visits over total
// first-day visits across every game in the snapshot, eligible or not.
// A dead week drifts at or below zero; the quietest breakout week in
// the practice set drifts at 0.15.
function platformDrift(games: Game[]): number {
  let first = 0;
  let last = 0;
  for (const g of games) {
    const d = g.daily_visits;
    if (d.length === 0) continue;
    first += d[0];
    last += d[d.length - 1];
  }
  return Math.log((last + 1) / (first + 1));
}

function rank(snapshot: unknown): string[] {
  if (typeof snapshot !== "object" || snapshot === null) return [];
  const gamesRaw = (snapshot as Record<string, unknown>).games;
  if (!Array.isArray(gamesRaw)) return [];
  const all: Game[] = [];
  for (const raw of gamesRaw) {
    const g = asGame(raw);
    if (g !== null) all.push(g);
  }
  // Dead-week gate first: nothing broke out, so list nothing.
  if (platformDrift(all) < DRIFT_GATE) return [];
  const eligible = all.filter((g) => g.visits < ELIGIBLE_VISITS);
  if (eligible.length === 0) return [];
  const absFeats = eligible.map((g) => absoluteFeatures(g));
  const medSlope = median(absFeats.map((f) => f[1]));
  const medLvl = median(absFeats.map((f) => f[0]));
  const medRatio = median(absFeats.map((f) => f[2]));
  const scored: Array<{ id: string; p: number }> = [];
  for (let i = 0; i < eligible.length; i++) {
    const f = [
      ...absFeats[i],
      absFeats[i][1] - medSlope,
      absFeats[i][0] - medLvl,
      absFeats[i][2] - medRatio,
    ];
    let logit = BIAS;
    for (let j = 0; j < FEATURES.length; j++) {
      logit += W[j] * ((f[j] - MU[j]) / SD[j]);
    }
    scored.push({ id: eligible[i].id, p: sigmoid(logit) });
  }
  // Highest probability first; id breaks ties so the output is stable.
  scored.sort((a, b) => b.p - a.p || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // How many breakouts to expect this week: the probabilities above the
  // floor, summed and scaled, rounded, capped at 10.
  let expected = 0;
  for (const s of scored) {
    if (s.p >= PICK_FLOOR) expected += s.p;
  }
  const picks = Math.min(
    MAX_PICKS,
    Math.max(0, Math.round(expected * PICK_SCALE)),
  );
  // A snapshot should never list the same game twice, but if it ever
  // contained two records with the same id the answer would repeat it,
  // and the rules fail any answer that repeats an id. Keep only the
  // first occurrence after sorting, which is the highest-probability
  // one, then take at most the expected number of picks.
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const s of scored) {
    if (unique.length >= picks) break;
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    unique.push(s.id);
  }
  return unique;
}

// The grader mounts one case at /input/<id>.in and reads /output/<id>.out
// with stdin closed; a local run pipes the snapshot on stdin instead.
function readInput(): { text: string; id: string | null } {
  try {
    const files = fs
      .readdirSync("/input")
      .filter((f) => f.endsWith(".in"))
      .sort();
    if (files.length > 0) {
      const id = files[0].slice(0, -3);
      return { text: fs.readFileSync(`/input/${files[0]}`, "utf-8"), id };
    }
  } catch {
    // No /input directory: fall through to stdin.
  }
  try {
    return { text: fs.readFileSync(0, "utf-8"), id: null };
  } catch {
    return { text: "", id: null };
  }
}

function main(): void {
  const { text, id } = readInput();
  let ranked: string[] = [];
  try {
    const snapshot: unknown = JSON.parse(text);
    ranked = rank(snapshot);
  } catch {
    ranked = [];
  }
  const answer = JSON.stringify({ ranked });
  if (id !== null) {
    fs.mkdirSync("/output", { recursive: true });
    fs.writeFileSync(`/output/${id}.out`, answer + "\n", "utf-8");
  } else {
    process.stdout.write(answer + "\n");
  }
}

main();
