// Bellfall solver + day-track assembly. The solver greedily builds a
// 5-domino placement using the exact production simulation, so a track is
// only shipped once a ringing chain has been proven to exist.

import { HISTORY_END, HISTORY_START, TRACK_TABLE, type TableTrack } from './history';
import { runSim, scoreRun, type ScoreBreakdown } from './sim';
import {
  BELL_X,
  MAX_DOMINOES,
  STARTER_X,
  dayNumberOf,
  dayStringOf,
  difficultyForDay,
  fallbackLayout,
  generateLayout,
  hashString,
  layoutSignature,
  legalXPositions,
  mulberry32,
  placementLegal,
  solutionSignature,
  trackNameFor,
  type Placement,
  type RawLayout,
  type Track,
} from './track';

const buildTrack = (day: string, layout: RawLayout, parTime: number, solution: Placement[]): Track => {
  const lastPlatform = layout.platforms.length - 1;
  return {
    day,
    name: trackNameFor(day),
    platforms: layout.platforms,
    starterX: STARTER_X,
    starterPlatform: 0,
    ball: layout.ball,
    bell: { x: BELL_X, y: layout.platforms[lastPlatform]!.y, platform: lastPlatform },
    parTime,
    solution,
  };
};

/** Provisional score for solver search (par unknown yet → time factor 1). */
const provisionalScore = (track: Track, placements: Placement[]): number => {
  const run = runSim(track, placements);
  const score = scoreRun({ ...track, parTime: Number.POSITIVE_INFINITY }, placements, run);
  // Small bonuses steer the greedy search toward full participation and ringing.
  return score.total + run.fallenCount * 12 + (run.bellRung ? 50 : 0);
};

export type SolveResult = {
  placements: Placement[];
  score: ScoreBreakdown;
  chainTime: number;
};

/**
 * Greedy placement search: repeatedly add the domino (right-falling) that
 * most improves the simulated outcome, focusing candidates near the chain's
 * current frontier and around the ball. Returns null when no 5-domino chain
 * rings the bell with a score of at least 850.
 */
const greedySolve = (track: Track, ballFirst: boolean): Placement[] | null => {
  // Search on a 1.0 stride for speed; a refinement pass polishes to 0.5.
  const allX = legalXPositions(track.platforms).filter((x) => Number.isInteger(x));
  const placements: Placement[] = [];

  if (ballFirst) {
    // Force the opening move to be the domino that sends the ball furthest.
    let best: Placement | null = null;
    let bestTravel = Number.NEGATIVE_INFINITY;
    for (const x of allX) {
      if (x < track.ball.x - 7 || x > track.ball.x - 1.5) continue;
      const candidate: Placement = { x, dir: 1 };
      if (!placementLegal(track.platforms, track.ball.x, placements, candidate)) continue;
      const run = runSim(track, [candidate]);
      if (run.ball.mode !== 'rest' && run.maxReachX > bestTravel) {
        bestTravel = run.maxReachX;
        best = candidate;
      }
    }
    if (best) placements.push(best);
  }

  for (let step = placements.length; step < MAX_DOMINOES; step++) {
    const baseRun = runSim(track, placements);
    const frontier = baseRun.maxReachX;
    const ballStruck = baseRun.ball.mode !== 'rest';

    const candidates: Placement[] = [];
    for (const x of allX) {
      const nearFrontier = x >= frontier - 8 && x <= frontier + 16;
      const nearBall = !ballStruck && x >= track.ball.x - 7 && x <= track.ball.x + 6;
      const nearBell = x >= track.bell.x - 12;
      if (!nearFrontier && !nearBall && !nearBell && step > 0) continue;
      const candidate: Placement = { x, dir: 1 };
      if (placementLegal(track.platforms, track.ball.x, placements, candidate)) {
        candidates.push(candidate);
      }
    }
    if (candidates.length === 0) return null;

    let best: Placement | null = null;
    let bestValue = Number.NEGATIVE_INFINITY;
    for (const candidate of candidates) {
      const value = provisionalScore(track, [...placements, candidate]);
      if (value > bestValue) {
        bestValue = value;
        best = candidate;
      }
    }
    if (!best) return null;
    placements.push(best);
  }

  // Refinement: nudge each domino by ±0.5 while the outcome improves.
  let current = provisionalScore(track, placements);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < placements.length; i++) {
      for (const shift of [-0.5, 0.5]) {
        const trial = placements.map((p, j) =>
          j === i ? { ...p, x: Math.round((p.x + shift) * 2) / 2 } : p
        );
        const legal = trial.every((p, j) =>
          placementLegal(track.platforms, track.ball.x, trial.filter((_, k) => k !== j), p)
        );
        if (!legal) continue;
        const value = provisionalScore(track, trial);
        if (value > current) {
          placements.splice(0, placements.length, ...trial);
          current = value;
        }
      }
    }
  }
  return placements;
};

const legalAll = (track: Track, placements: Placement[]): boolean =>
  placements.every((p, j) =>
    placementLegal(track.platforms, track.ball.x, placements.filter((_, k) => k !== j), p)
  );

/**
 * Human forgiveness (generator v2.1): a solver chain that only rings at one
 * exact pixel is not a fair daily. Center each domino in the interval of
 * positions that still ring the bell, so a human tap a few pixels off the
 * solver's spot keeps the chain alive. Measured 2026-12-06: centering lifts
 * the jitter ring-rate on most judging-window days (e.g. 2026-12-13 from
 * 45% to 67% at sigma 1.2 track units).
 */
export const centerPlacements = (track: Track, placements: Placement[]): Placement[] => {
  let current = placements.map((p) => ({ ...p }));
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (let i = 0; i < current.length; i++) {
      const base = current[i]!.x;
      const feasible: number[] = [];
      for (let s = -3; s <= 3.001; s += 0.5) {
        const x = Math.round((base + s) * 2) / 2;
        const trial = current.map((p, j) => (j === i ? { ...p, x } : p));
        if (!legalAll(track, trial)) continue;
        if (runSim(track, trial).bellRung) feasible.push(x);
      }
      if (feasible.length === 0) continue;
      const center = Math.round(((Math.min(...feasible) + Math.max(...feasible)) / 2) * 2) / 2;
      if (center === base) continue;
      const trial = current.map((p, j) => (j === i ? { ...p, x: center } : p));
      if (legalAll(track, trial) && runSim(track, trial).bellRung) {
        current = trial;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return current;
};

/**
 * Fraction of imprecise copies of a chain that still ring the bell. Each
 * domino is jittered by a deterministic triangular distribution (sigma in
 * track units; 1.2 units is about 4px on a 350px phone). This models a
 * player who read the reach arcs and roughly knows where dominoes belong,
 * but taps like a human. Layouts whose best chain scores under the
 * threshold are knife-edge days (usually the ball must fly 50+ units
 * unaided) and the generator rejects them.
 */
export const jitterRingRate = (track: Track, placements: Placement[], trials = 80): number => {
  const rng = mulberry32(hashString(`bellfall-v21:jitter:${track.day}:${placements.map((p) => p.x).join(',')}`));
  let legal = 0;
  let rung = 0;
  for (let t = 0; t < trials; t++) {
    const trial: Placement[] = [];
    let ok = true;
    for (const p of placements) {
      const jitter = Math.round(((rng() + rng() + rng() - 1.5) * 1.2) * 2) / 2;
      const candidate: Placement = { x: Math.round((p.x + jitter) * 2) / 2, dir: p.dir };
      if (!placementLegal(track.platforms, track.ball.x, trial, candidate)) {
        ok = false;
        break;
      }
      trial.push(candidate);
    }
    if (!ok) continue;
    legal++;
    if (runSim(track, trial).bellRung) rung++;
    // Early exit: even if every remaining trial rang, the rate could not
    // reach the acceptance threshold (legal only grows, so this is safe).
    const remaining = trials - t - 1;
    if (legal >= 20 && (rung + remaining) / (legal + remaining) < MIN_JITTER_RING_RATE) break;
  }
  return legal === 0 ? 0 : rung / legal;
};

export const MIN_JITTER_RING_RATE = 0.35;

export const solveTrack = (track: Track): SolveResult | null => {
  for (const ballFirst of [false, true]) {
    const greedy = greedySolve(track, ballFirst);
    if (!greedy) continue;
    // Cheap fragility pre-filter: when every domino sits before the ball and
    // the ball must then fly 55+ units unaided, the chain lives or dies on
    // strike precision (measured ring-rates of 8–17% under tap jitter).
    // Reject before paying for centering + jitter evaluation.
    const maxX = Math.max(...greedy.map((p) => p.x));
    if (maxX <= track.ball.x + 2 && track.bell.x - track.ball.x > 55) continue;
    const placements = centerPlacements(track, greedy);
    const run = runSim(track, placements);
    if (!run.bellRung) continue;
    const parTime = Math.round(run.chainTime * 1.5 * 100) / 100;
    const score = scoreRun({ ...track, parTime }, placements, run);
    if (score.total < 850) continue;
    if (jitterRingRate(track, placements) < MIN_JITTER_RING_RATE) continue;
    return { placements, score, chainTime: run.chainTime };
  }
  return null;
};

const trackCache = new Map<string, Track>();

/**
 * Generator v2.1 anti-duplicate window: a day's solver solution and coarse
 * layout shape must differ from every one of the previous 45 days. Tracks
 * for 2026-12-01..2027-11-30 are precomputed in history.ts (the epoch
 * algorithm's output, test-verified as a fixed point), so getDayTrack is a
 * table lookup — generation cost never lands on a first render or a cold
 * serverless instance. Days after the table fall back to iterative
 * generation from its end. Either way the result is a pure, deterministic
 * function of the day on client and server alike.
 */
export const ANTI_DUPLICATE_WINDOW = 45;
const EPOCH_DAY = dayNumberOf(HISTORY_START);
const TABLE_END_DAY = dayNumberOf(HISTORY_END);
let filledThrough = TABLE_END_DAY;

const signaturesOf = (track: Track): string[] => [
  solutionSignature(track.solution),
  layoutSignature({ platforms: track.platforms, ball: track.ball }),
];

const trackFromTable = (day: string, entry: TableTrack): Track =>
  buildTrack(
    day,
    {
      platforms: entry.platforms.map(([x0, x1, y]) => ({ x0, x1, y })),
      ball: { x: entry.ball[0], platform: entry.ball[1] },
    },
    entry.parTime,
    entry.solution.map(([x, dir]) => ({ x, dir: dir === -1 ? -1 : 1 }) as Placement)
  );

/** Accepted signatures of the 45 days before `day`, from table or cache. */
export const historySignaturesFor = (day: string): Set<string> => {
  const target = dayNumberOf(day);
  const history = new Set<string>();
  for (let d = Math.max(EPOCH_DAY, target - ANTI_DUPLICATE_WINDOW); d < target; d++) {
    const dayStr = dayStringOf(d);
    const tableEntry = TRACK_TABLE[dayStr];
    if (tableEntry) {
      for (const sig of signaturesOf(trackFromTable(dayStr, tableEntry))) history.add(sig);
      continue;
    }
    const prior = trackCache.get(dayStr);
    if (prior) for (const sig of signaturesOf(prior)) history.add(sig);
  }
  return history;
};

/** Generate one day, rejecting candidates whose signatures appear in `history`. */
export const generateDayWithHistory = (day: string, history: ReadonlySet<string>): Track => {
  const band = difficultyForDay(day);
  const rng = mulberry32(hashString(`bellfall-v2:track:${day}`));
  for (let attempt = 0; attempt < 48; attempt++) {
    const gentle = Math.min(4, band.gentleStart + Math.floor(attempt / 8));
    const layout = generateLayout(rng, gentle, band);
    if (history.has(layoutSignature(layout))) continue;
    const draft = buildTrack(day, layout, 10, []);
    const solved = solveTrack(draft);
    if (solved && !history.has(solutionSignature(solved.placements))) {
      return buildTrack(day, layout, Math.round(solved.chainTime * 1.5 * 100) / 100, solved.placements);
    }
  }

  // Fallback variants rotate by day; take the first whose solution is fresh.
  for (let v = 0; v < 5; v++) {
    const layout = fallbackLayout(dayNumberOf(day) + v);
    const draft = buildTrack(day, layout, 10, []);
    const solved = solveTrack(draft);
    if (solved && !history.has(solutionSignature(solved.placements))) {
      return buildTrack(day, layout, Math.round(solved.chainTime * 1.5 * 100) / 100, solved.placements);
    }
  }
  throw new Error(`Bellfall: no solvable track for ${day} (fallback failed)`);
};

/**
 * The deterministic track for a UTC day. Layouts are drawn from the day's
 * rng stream with escalating gentleness until the solver proves one and the
 * anti-duplicate window accepts it; hand-built fallback variants are the
 * final resort (also solver-verified).
 */
export const getDayTrack = (day: string): Track => {
  const cached = trackCache.get(day);
  if (cached) return cached;

  const target = dayNumberOf(day);
  if (target < EPOCH_DAY) {
    // Pre-launch days (dev/tests only) generate without history.
    const track = generateDayWithHistory(day, new Set());
    trackCache.set(day, track);
    return track;
  }

  if (target <= TABLE_END_DAY) {
    const tableEntry = TRACK_TABLE[day];
    if (!tableEntry) throw new Error(`Bellfall: track table missing ${day}`);
    const track = trackFromTable(day, tableEntry);
    trackCache.set(day, track);
    return track;
  }

  // Beyond the precomputed table: generate iteratively from its end.
  while (filledThrough < target) {
    const next = filledThrough + 1;
    trackCache.set(dayStringOf(next), generateDayWithHistory(dayStringOf(next), historySignaturesFor(dayStringOf(next))));
    filledThrough = next;
  }
  return trackCache.get(day)!;
};

/**
 * Two clearly-labeled seed chains for the community layer, so the first
 * player of the day still sees a best-chain replay. Chain A is the solver
 * solution; chain B is a nudged variant that still rings the bell.
 */
export const seedChains = (track: Track): Placement[][] => {
  const a = track.solution;
  // Variant B: nudge dominoes one at a time, keeping every nudge that still
  // rings the bell — a visibly different chain with the same happy ending.
  let b: Placement[] = a.map((p) => ({ ...p }));
  for (const shift of [-1, 1, -0.5, 0.5]) {
    for (let i = 0; i < b.length; i++) {
      const trial = b.map((p, j) => (j === i ? { ...p, x: Math.round((p.x + shift) * 2) / 2 } : p));
      const legal = trial.every((p, j) =>
        placementLegal(track.platforms, track.ball.x, trial.filter((_, k) => k !== j), p)
      );
      if (legal && runSim(track, trial).bellRung) b = trial;
    }
  }
  return [a, b];
};
