// Undervisited Radar: rank the Roblox games most likely to pass 100,000
// total visits within 30 days of the snapshot.
//
// Reads one snapshot ({"snapshot_date", "games": [...]}) from
// /input/<id>.in and writes {"ranked": [ids]} to /output/<id>.out
// (stdin/stdout fallback for local runs). Node 22, stdlib only, no
// network, no randomness, no clock: the same input always produces the
// same bytes.
//
// Method
// ------
// A game breaks out when its visits plus its next-30-days visits reach
// 100,000, so from under 25,000 visits it needs roughly 2,500-3,300
// visits a day, sustained, for a month. In the 12 public practice
// snapshots the games that did that are not the ones with the most
// visits today: they are young, still-accelerating growers whose daily
// visits are climbing steeply (log-linear slope ~0.1-0.3/day), whose
// last days run well above their first week, and whose players stick
// around (high favorites share, long sessions). Games released more
// than 60 days ago never broke out in the practice set (0 of 872), and
// one-day launches with no history behind them usually fizzle, however
// big their single day looks.
//
// Those observations are a logistic model over 20 per-game features,
// fitted on the 12 public practice snapshots (2,325 eligible games,
// 68 breakouts) and validated leave-one-snapshot-out: it passes 8 of
// 9 breakout weeks at the 0.2 bar, 6 at 0.4 and 3 at 0.6, and the
// sponsor's example exactly. Games are ranked by predicted breakout
// probability; only games at p >= 0.35 are listed, at most 10, so a
// quiet week yields a short, high-confidence list instead of ten
// guesses, and a week with no plausible grower yields an empty list
// (which is the only passing answer when nothing breaks out).
// The 0.35 cutoff (raised from 0.25) is set by the scoring rule, which
// takes credit away for every wrong pick: on the 13 public examples it
// lifts the pass count from 7 to 9 and the summed score from 5.53 to
// 6.49, and in leave-one-snapshot-out validation it keeps the 0.2/0.4
// pass counts and adds one at the 0.6 bar. Below 0.35 the tail picks
// are mostly wrong (p02: five picks score 0.34, two score 0.61);
// above it the example itself drops out (g114 sits below 0.40).

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

// --- fitted model (logistic regression on the 12 practice snapshots) ---
// Features, in order: log_l7, log_act, log_l1, slope, rslope, accel,
// l1_l7, favr, sess, log_days, old, cv_act, r2, pace, log_vis, nact,
// growth, momentum, consist, last3max. See featuresOf() for definitions.
const WEIGHTS = [
  0.038851, -0.245619, 0.887181, 1.562732, -1.221961, 0.352949, 0.619336,
  0.410081, 0.273909, 0.834324, -1.758105, -1.16328, -0.037115, 0.272972,
  0.85389, 0.663671, -0.150736, 1.149926, 0.04209, 0.412353,
];
const MEANS = [
  4.624823, 4.727092, 4.727516, 0.020728, 0.025825, 1.152484, 1.181238,
  0.052467, 13.89871, 3.572775, 0.373333, 0.369781, 0.418754, 1.45641,
  8.060291, 0.913917, 1.969682, 1.962151, 0.52129, 1.281087,
];
const SDS = [
  1.50224, 1.512829, 1.571009, 0.088532, 0.116816, 0.40212, 0.562187,
  0.029847, 7.748136, 1.581743, 0.48369, 0.372934, 0.345065, 1.115414,
  1.31499, 0.215868, 1.364167, 1.395436, 0.355916, 0.368406,
];
const BIAS = -6.049267;
const THRESHOLD = 0.35; // minimum predicted breakout probability to list
const MAX_PICKS = 10;
const ELIGIBLE_VISITS = 25000;

const clamp = (x: number, lo: number, hi: number): number =>
  Math.min(Math.max(x, lo), hi);

function num(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// Least-squares slope (and R^2) of log daily visits over the given day
// indices. With two points the slope is the two-point slope and R^2 is
// 1; with fewer, both are 0.
function logSlope(daily: number[], idx: number[]): { slope: number; r2: number } {
  if (idx.length < 2) return { slope: 0, r2: 0 };
  if (idx.length === 2) {
    const dx = Math.max(1, idx[1] - idx[0]);
    return { slope: (Math.log(daily[idx[1]]) - Math.log(daily[idx[0]])) / dx, r2: 1 };
  }
  let mx = 0;
  let my = 0;
  for (const i of idx) {
    mx += i;
    my += Math.log(daily[i]);
  }
  mx /= idx.length;
  my /= idx.length;
  let den = 0;
  let cov = 0;
  let ssTot = 0;
  for (const i of idx) {
    const dx = i - mx;
    const dy = Math.log(daily[i]) - my;
    den += dx * dx;
    cov += dx * dy;
    ssTot += dy * dy;
  }
  const slope = den === 0 ? 0 : cov / den;
  let ssRes = 0;
  for (const i of idx) {
    const fit = my + slope * (i - mx);
    ssRes += (Math.log(daily[i]) - fit) ** 2;
  }
  return { slope, r2: ssTot > 0 ? 1 - ssRes / ssTot : 0 };
}

interface Game {
  id: string;
  visits: number;
  favorites: number;
  avgSessionMin: number;
  daysSinceRelease: number;
  daily: number[];
}

// The 20 features, in the order WEIGHTS/MEANS/SDS list them.
function featuresOf(g: Game): number[] {
  const d = g.daily;
  const n = d.length;
  const active: number[] = [];
  for (let i = 0; i < n; i++) if (d[i] > 0) active.push(i);
  const nAct = active.length;

  const last7 = d.slice(-7).reduce((a, b) => a + b, 0) / 7;
  const last3 = d.slice(-3).reduce((a, b) => a + b, 0) / 3;
  const last1 = n > 0 ? d[n - 1] : 0;
  const first7 = d.slice(0, 7).reduce((a, b) => a + b, 0) / 7;
  const actMean = nAct > 0 ? active.reduce((a, i) => a + d[i], 0) / nAct : 0;

  const { slope, r2 } = logSlope(d, active);
  const recent = active.filter((i) => i >= n - 7);
  const { slope: rSlope } = logSlope(d, recent);

  let cvAct = 0;
  if (nAct >= 2 && actMean > 0) {
    let sq = 0;
    for (const i of active) sq += (d[i] - actMean) ** 2;
    cvAct = Math.sqrt(sq / nAct) / actMean;
  }

  const lifetime = g.visits / Math.max(g.daysSinceRelease, 1);
  const daysAbove = d.slice(-7).filter((v) => v > first7).length;

  return [
    Math.log(last7 + 1), // log_l7: recent daily level
    Math.log(actMean + 1), // log_act: level over days with any visits
    Math.log(last1 + 1), // log_l1: most recent day
    clamp(slope, -0.1, 0.4), // slope: log-linear growth over active days
    clamp(rSlope, -0.1, 0.4), // rslope: growth over the last 7 days only
    clamp(last3 / Math.max(last7, 1), 0.5, 2), // accel: last 3 vs last 7
    clamp(last1 / Math.max(last7, 1), 0, 2.5), // l1_l7: last day vs last 7
    g.favorites / Math.max(g.visits, 1), // favr: favorites share
    g.avgSessionMin, // sess: average session length, minutes
    Math.log(Math.max(g.daysSinceRelease, 1)), // log_days
    g.daysSinceRelease > 60 ? 1 : 0, // old: released >60 days ago
    clamp(cvAct, 0, 1.5), // cv_act: volatility over active days
    r2, // r2: how clean the log-linear growth is
    clamp(last7 / Math.max(lifetime, 1), 0, 5), // pace: current vs lifetime pace
    Math.log(g.visits + 1), // log_vis
    Math.min(nAct, 7) / 7, // nact: days with visits, capped at a week
    clamp(last7 / Math.max(first7, 1), 0, 4), // growth: last 7 vs first 7
    clamp(last3 / Math.max(first7, 1), 0, 4), // momentum: last 3 vs first 7
    daysAbove / 7, // consist: share of last 7 days above first-week mean
    clamp(Math.max(...d.slice(-3), 0) / Math.max(last3, 1), 1, 3), // last3max: spikiness of last 3 days
  ];
}

function breakoutProbability(g: Game): number {
  const f = featuresOf(g);
  let z = BIAS;
  for (let i = 0; i < WEIGHTS.length; i++) {
    z += WEIGHTS[i] * ((f[i] - MEANS[i]) / SDS[i]);
  }
  z = clamp(z, -30, 30);
  return 1 / (1 + Math.exp(-z));
}

function parseGame(raw: unknown): Game | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === "string" ? o.id : String(o.id ?? "");
  if (!id) return null;
  const dailyRaw = Array.isArray(o.daily_visits) ? o.daily_visits : [];
  const daily = dailyRaw.map((v) => Math.max(0, Math.floor(num(v, 0))));
  return {
    id,
    visits: Math.max(0, Math.floor(num(o.visits, 0))),
    favorites: Math.max(0, Math.floor(num(o.favorites, 0))),
    avgSessionMin: Math.max(0, num(o.avg_session_min, 0)),
    daysSinceRelease: Math.max(0, Math.floor(num(o.days_since_release, 0))),
    daily,
  };
}

function rank(snapshot: unknown): string[] {
  const games =
    snapshot && typeof snapshot === "object" && Array.isArray((snapshot as { games?: unknown }).games)
      ? ((snapshot as { games: unknown[] }).games as unknown[])
      : [];
  const scored: { id: string; p: number }[] = [];
  for (const raw of games) {
    const g = parseGame(raw);
    if (!g || g.visits >= ELIGIBLE_VISITS || g.daily.length === 0) continue;
    const p = breakoutProbability(g);
    if (p >= THRESHOLD) scored.push({ id: g.id, p });
  }
  // Highest probability first; id breaks ties so the output is stable.
  scored.sort((a, b) => (b.p - a.p) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // A snapshot should never list the same game twice, but if it ever
  // contained two records with the same id the answer would repeat it,
  // and the rules fail any answer that repeats an id. Keep only the
  // first occurrence after sorting, which is the highest-probability
  // one, then take at most 10 distinct ids.
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const s of scored) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    unique.push(s.id);
  }
  return unique.slice(0, MAX_PICKS).map((id) => id);
}

function main(): void {
  let text = "";
  let caseId = "";
  const inputDir = "/input";
  try {
    if (existsSync(inputDir)) {
      const files = readdirSync(inputDir).filter((f) => f.endsWith(".in")).sort();
      if (files.length > 0) {
        caseId = basename(files[0], ".in");
        text = readFileSync(join(inputDir, files[0]), "utf8");
      }
    }
  } catch {
    // fall through to stdin below
  }
  if (!text && !process.stdin.isTTY) {
    try {
      text = readFileSync(0, "utf8");
    } catch {
      text = "";
    }
  }

  let ranked: string[] = [];
  try {
    const snapshot = text.trim() ? JSON.parse(text) : null;
    ranked = rank(snapshot);
  } catch {
    ranked = [];
  }

  const out = JSON.stringify({ ranked }) + "\n";
  if (caseId) {
    try {
      mkdirSync("/output", { recursive: true });
      writeFileSync(join("/output", `${caseId}.out`), out, "utf8");
    } catch {
      process.stdout.write(out);
      return;
    }
  }
  process.stdout.write(out);
}

main();
