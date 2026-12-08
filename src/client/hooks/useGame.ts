import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AttemptOutcome,
  CommunityPayload,
  HintResponse,
  InitResponse,
  LockResponse,
  MyResult,
  PublicTrack,
  ReplayResponse,
  SubmitResponse,
} from '../../shared/api';
import {
  MAX_ATTEMPTS,
  MAX_HINTS,
  penalizeScore,
  penalizedBreakdown,
} from '../../shared/attempts';
import {
  DT,
  createSim,
  runSim,
  scoreRun,
  type BallState,
  type DominoState,
  type ScoreBreakdown,
  type SimEvent,
  type SimStepper,
} from '../../shared/sim';
import { getDayTrack, seedChains, solveTrack } from '../../shared/solve';
import {
  MAX_DOMINOES,
  dayNumberOf,
  dayStringOf,
  decodeReplayCode,
  encodeReplayCode,
  placementLegal,
  platformIndexAt,
  quantizeX,
  utcDayString,
  validatePlacements,
  type Placement,
  type Track,
} from '../../shared/track';
import { audioEngine } from '../audio';

export type GamePhase = 'loading' | 'place' | 'animating' | 'result';
export type AnimKind = 'scored' | 'practice' | 'ghost' | 'replay';

export type SimView = {
  dominoes: DominoState[];
  ball: BallState;
  bellRung: boolean;
};

export type GameState = {
  phase: GamePhase;
  localMode: boolean;
  /** Init fetch failed on Reddit: show a retry instead of silently faking a local game. */
  initFailed: boolean;
  returned: boolean;
  track: PublicTrack;
  placements: Placement[];
  selected: number | null;
  /** Solver-suggested next domino shown as a ghost; tap it to place. */
  hint: Placement | null;
  simView: SimView | null;
  animKind: AnimKind;
  watchLabel: string;
  practice: boolean;
  practiceScore: ScoreBreakdown | null;
  practiceBellRung: boolean;
  result: MyResult | null;
  histogram: number[];
  community: CommunityPayload | null;
  playerCount: number;
  streak: number;
  tomorrow: { name: string } | null;
  muted: boolean;
  submitting: boolean;
  error: string | null;
  /** Scored topples used today (0–3). */
  attemptsUsed: number;
  /** Server-counted hints used in scored play. */
  hintsUsed: number;
  /** True once today's score is locked (locked early or 3 topples used). */
  locked: boolean;
  /** Outcome of the most recent scored topple, for the adjust/lock panel. */
  lastAttempt: AttemptOutcome | null;
  /** Placements of the most recent scored topple (adjust starting point). */
  lastPlacements: Placement[];
  /** Topple pressed once with <5 dominoes in scored play; needs a confirm tap. */
  confirmTopple: boolean;
};

const toPublicTrack = (track: Track): PublicTrack => ({
  day: track.day,
  name: track.name,
  platforms: track.platforms,
  starterX: track.starterX,
  starterPlatform: track.starterPlatform,
  ball: track.ball,
  bell: track.bell,
  parTime: track.parTime,
});

/** Rebuild a full Track from the public payload for local sim/scoring. */
const fullTrack = (pub: PublicTrack): Track => ({ ...pub, solution: [] });

const localCommunity = (track: Track, own?: { placements: Placement[]; score: number }): CommunityPayload => {
  const seeds = seedChains(track);
  const topChains = [
    ...(own ? [{ placements: own.placements, score: own.score, label: 'Your chain' }] : []),
    ...seeds.map((placements) => ({
      placements,
      score: scoreRun(track, placements, runSim(track, placements)).total,
      label: 'Seed chain',
    })),
  ].slice(0, 3);
  const heatmap = new Array<number>(50).fill(0);
  if (own) {
    for (const p of own.placements) {
      const bin = Math.min(49, Math.floor(p.x / 2));
      heatmap[bin] = (heatmap[bin] ?? 0) + 1;
    }
  }
  return {
    topChains,
    heatmap,
    playerCount: own ? 1 : 0,
    label: own ? 'Local preview — your chain + seed chains' : 'Local preview — seed chains',
  };
};

type StoredLocalResult = {
  placements: Placement[];
  score: ScoreBreakdown;
  bellRung: boolean;
  streak: number;
  attemptsUsed: number;
  hintsUsed: number;
  locked: boolean;
  attemptPenalty: number;
  hintPenalty: number;
  lastPlacements: Placement[];
  lastAttempt: AttemptOutcome | null;
};

const parseLocalResult = (raw: string | null): StoredLocalResult | null => {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object') return null;
    if (!('placements' in parsed) || !('score' in parsed)) return null;
    const placementsRaw: unknown = parsed.placements;
    const score: unknown = parsed.score;
    if (!Array.isArray(placementsRaw) || score === null || typeof score !== 'object') return null;
    const placements: Placement[] = [];
    for (const entry of placementsRaw) {
      if (entry === null || typeof entry !== 'object') return null;
      if (!('x' in entry) || !('dir' in entry)) return null;
      const x: unknown = Reflect.get(entry, 'x');
      const dir: unknown = Reflect.get(entry, 'dir');
      if (typeof x !== 'number' || (dir !== 1 && dir !== -1)) return null;
      placements.push({ x, dir });
    }
    const num = (field: string): number | null => {
      if (!(field in score)) return null;
      const v: unknown = Reflect.get(score, field);
      return typeof v === 'number' ? v : null;
    };
    const reach = num('reach');
    const bell = num('bell');
    const chain = num('chain');
    const efficiency = num('efficiency');
    const total = num('total');
    if (reach === null || bell === null || chain === null || efficiency === null || total === null) return null;
    const streakRaw: unknown = 'streak' in parsed ? Reflect.get(parsed, 'streak') : 1;
    const numOr = (field: string, fallback: number): number => {
      if (!(field in parsed)) return fallback;
      const v: unknown = Reflect.get(parsed, field);
      return typeof v === 'number' ? v : fallback;
    };
    const lastPlacements: Placement[] = [];
    const lastRaw: unknown = 'lastPlacements' in parsed ? Reflect.get(parsed, 'lastPlacements') : null;
    if (Array.isArray(lastRaw)) {
      for (const entry of lastRaw) {
        if (entry !== null && typeof entry === 'object' && 'x' in entry && 'dir' in entry) {
          const x: unknown = Reflect.get(entry, 'x');
          const dir: unknown = Reflect.get(entry, 'dir');
          if (typeof x === 'number' && (dir === 1 || dir === -1)) lastPlacements.push({ x, dir });
        }
      }
    }
    return {
      placements,
      score: { reach, bell, chain, efficiency, total },
      bellRung: 'bellRung' in parsed && parsed.bellRung === true,
      streak: typeof streakRaw === 'number' ? streakRaw : 1,
      // Pre-ladder saves were single-attempt locked results.
      attemptsUsed: numOr('attemptsUsed', 1),
      hintsUsed: numOr('hintsUsed', 0),
      locked: 'locked' in parsed ? parsed.locked === true : true,
      attemptPenalty: numOr('attemptPenalty', 0),
      hintPenalty: numOr('hintPenalty', 0),
      lastPlacements: lastPlacements.length > 0 ? lastPlacements : placements,
      lastAttempt: null,
    };
  } catch {
    return null;
  }
};

const finalView = (track: Track, placements: Placement[]): SimView => {
  const run = runSim(track, placements);
  return { dominoes: run.dominoes, ball: run.ball, bellRung: run.bellRung };
};

export const useGame = () => {
  // The day track is deterministic, so the scene can render instantly while
  // /api/init is still in flight; the server track replaces it on arrival.
  const bootTrack = getDayTrack(utcDayString(new Date()));
  const [state, setState] = useState<GameState>({
    phase: 'loading',
    localMode: false,
    initFailed: false,
    returned: false,
    track: toPublicTrack(bootTrack),
    placements: [],
    selected: null,
    hint: null,
    simView: null,
    animKind: 'scored',
    watchLabel: '',
    practice: false,
    practiceScore: null,
    practiceBellRung: false,
    result: null,
    histogram: new Array<number>(10).fill(0),
    community: null,
    playerCount: 0,
    streak: 0,
    tomorrow: null,
    muted: false,
    submitting: false,
    error: null,
    attemptsUsed: 0,
    hintsUsed: 0,
    locked: false,
    lastAttempt: null,
    lastPlacements: [],
    confirmTopple: false,
  });

  const stateRef = useRef(state);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const simRef = useRef<SimStepper | null>(null);
  const rafRef = useRef<number | null>(null);
  const animPlacementsRef = useRef<Placement[]>([]);

  const patch = useCallback((partial: Partial<GameState>) => {
    setState((prev) => ({ ...prev, ...partial }));
  }, []);

  const stopAnimation = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    simRef.current = null;
  }, []);

  const finishAnimation = useCallback(() => {
    const current = stateRef.current;
    const sim = simRef.current;
    stopAnimation();
    if (!sim) return;
    const run = sim.result();
    const view: SimView = { dominoes: run.dominoes, ball: run.ball, bellRung: run.bellRung };
    const placements = animPlacementsRef.current;

    if (current.animKind === 'ghost' || current.animKind === 'replay') {
      patch({ phase: 'result', simView: view });
      return;
    }
    if (current.animKind === 'practice') {
      const track = fullTrack(current.track);
      patch({
        phase: 'result',
        simView: view,
        practiceScore: scoreRun(track, placements, run),
        practiceBellRung: run.bellRung,
      });
      return;
    }
    // Scored run: submit the placements; the server re-runs the sim.
    patch({ simView: view, submitting: true, error: null });
    const submitScored = async (): Promise<void> => {
      if (current.localMode) {
        const track = getDayTrack(current.track.day);
        const rawScore = scoreRun(track, placements, run);
        const attempt = current.attemptsUsed + 1;
        const penalized = penalizeScore(rawScore, attempt - 1, current.hintsUsed);
        const previousBest = current.result;
        const isBest = !previousBest || penalized.total > previousBest.score.total;
        const lockedNow = attempt >= MAX_ATTEMPTS;
        const lastDay = localStorage.getItem('bellfall:lastDay');
        const yesterday = dayStringOf(dayNumberOf(track.day) - 1);
        const streak = attempt === 1 ? (lastDay === yesterday ? current.streak + 1 : 1) : current.streak;
        const bestPlacements = isBest ? placements : previousBest!.placements;
        const bestScore = isBest ? penalizedBreakdown(penalized) : previousBest!.score;
        const attemptOutcome: AttemptOutcome = {
          attempt,
          rawTotal: rawScore.total,
          finalTotal: penalized.total,
          bellRung: run.bellRung,
          isBest,
          attemptPenalty: penalized.attemptPenalty,
          hintPenalty: penalized.hintPenalty,
        };
        const stored: StoredLocalResult = {
          placements: bestPlacements,
          score: bestScore,
          bellRung: isBest ? run.bellRung : previousBest!.bellRung,
          streak,
          attemptsUsed: attempt,
          hintsUsed: current.hintsUsed,
          locked: lockedNow,
          attemptPenalty: isBest ? penalized.attemptPenalty : previousBest!.attemptPenalty,
          hintPenalty: isBest ? penalized.hintPenalty : previousBest!.hintPenalty,
          lastPlacements: placements,
          lastAttempt: attemptOutcome,
        };
        try {
          localStorage.setItem(`bellfall:${track.day}`, JSON.stringify(stored));
          localStorage.setItem('bellfall:streak', String(streak));
          localStorage.setItem('bellfall:lastDay', track.day);
        } catch {
          // Preview storage is best-effort.
        }
        const histogram = new Array<number>(10).fill(0);
        histogram[Math.min(9, Math.floor(bestScore.total / 100))] = 1;
        patch({
          phase: 'result',
          submitting: false,
          returned: false,
          attemptsUsed: attempt,
          locked: lockedNow,
          lastAttempt: attemptOutcome,
          lastPlacements: placements,
          confirmTopple: false,
          result: {
            placements: bestPlacements,
            score: bestScore,
            bellRung: stored.bellRung,
            rank: 1,
            totalPlayers: 1,
            streak,
            tier: streak >= 3 ? 'Chainwright' : 'First Fall',
            replayCode: encodeReplayCode(bestPlacements),
            attemptsUsed: attempt,
            hintsUsed: current.hintsUsed,
            attemptPenalty: stored.attemptPenalty,
            hintPenalty: stored.hintPenalty,
            locked: lockedNow,
          },
          histogram,
          community: localCommunity(track, { placements: bestPlacements, score: bestScore.total }),
          playerCount: 1,
          streak,
        });
        return;
      }
      try {
        const res = await fetch('/api/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ day: current.track.day, placements }),
        });
        const data: SubmitResponse | { status: 'error'; message: string } = await res.json();
        if (!res.ok || !('result' in data)) {
          throw new Error('message' in data ? data.message : 'Submit failed');
        }
        patch({
          phase: 'result',
          submitting: false,
          returned: data.locked,
          result: data.result,
          placements: data.result.placements,
          histogram: data.histogram,
          community: data.community,
          playerCount: data.community.playerCount,
          streak: data.result.streak,
          attemptsUsed: data.attemptsUsed,
          hintsUsed: data.result.hintsUsed,
          locked: data.locked,
          lastAttempt: data.attempt,
          lastPlacements: placements,
          confirmTopple: false,
          simView: finalView(fullTrack(current.track), placements),
        });
      } catch (err) {
        patch({
          phase: 'place',
          submitting: false,
          simView: null,
          error: err instanceof Error ? err.message : 'Submit failed — try again',
        });
      }
    };
    void submitScored();
  }, [patch, stopAnimation]);

  const playEvents = useCallback((events: SimEvent[]) => {
    for (const event of events) {
      if (event.type === 'trigger') audioEngine.clack(Math.max(0, event.index - 1));
      else if (event.type === 'land') audioEngine.land();
      else if (event.type === 'ballStrike' || event.type === 'ballLand') audioEngine.thock();
      else if (event.type === 'bell') audioEngine.bell();
    }
  }, []);

  const startAnimation = useCallback(
    (placements: Placement[], kind: AnimKind, label: string) => {
      const current = stateRef.current;
      stopAnimation();
      animPlacementsRef.current = placements;
      const track = fullTrack(current.track);
      const sim = createSim(track, placements);
      simRef.current = sim;

      const reducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      patch({
        phase: 'animating',
        animKind: kind,
        watchLabel: label,
        placements,
        selected: null,
        error: null,
        simView: { dominoes: sim.snapshot().dominoes, ball: sim.snapshot().ball, bellRung: false },
      });

      if (reducedMotion) {
        while (!sim.done) playEvents(sim.step());
        finishAnimation();
        return;
      }

      let lastTs: number | null = null;
      let accumulator = 0;
      const frame = (ts: number): void => {
        if (simRef.current !== sim) return;
        if (lastTs === null) lastTs = ts;
        accumulator += Math.min(0.1, (ts - lastTs) / 1000);
        lastTs = ts;
        let steps = 0;
        while (accumulator >= DT && steps < 480 && !sim.done) {
          playEvents(sim.step());
          accumulator -= DT;
          steps += 1;
        }
        const snap = sim.snapshot();
        patch({ simView: { dominoes: [...snap.dominoes], ball: { ...snap.ball }, bellRung: snap.bellRung } });
        if (sim.done) {
          finishAnimation();
          return;
        }
        rafRef.current = requestAnimationFrame(frame);
      };
      rafRef.current = requestAnimationFrame(frame);
    },
    [finishAnimation, patch, playEvents, stopAnimation]
  );

  const skipAnimation = useCallback(() => {
    const sim = simRef.current;
    if (!sim) return;
    while (!sim.done) playEvents(sim.step());
    finishAnimation();
  }, [finishAnimation, playEvents]);

  // --- Init ---------------------------------------------------------------
  const loadInitRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    const init = async (): Promise<void> => {
    patch({ phase: 'loading', initFailed: false, error: null });
    try {
      const res = await fetch('/api/init');
      if (!res.ok) throw new Error('init failed');
      const data: InitResponse = await res.json();
      const track = fullTrack(data.track);
      const attemptState = data.attemptState;
      patch({
        phase: attemptState.locked ? 'result' : 'place',
        returned: attemptState.locked,
        track: data.track,
        placements: attemptState.locked
          ? (data.myResult ? data.myResult.placements : [])
          : attemptState.lastPlacements,
        simView: attemptState.locked && data.myResult ? finalView(track, data.myResult.placements) : null,
        result: attemptState.best,
        histogram: data.histogram,
        community: data.community,
        playerCount: data.playerCount,
        streak: data.streak,
        tomorrow: data.tomorrow,
        attemptsUsed: attemptState.attemptsUsed,
        hintsUsed: attemptState.hintsUsed,
        locked: attemptState.locked,
        lastPlacements: attemptState.lastPlacements,
      });
    } catch {
      const host = typeof window !== 'undefined' ? window.location.hostname : '';
      const onReddit = /(^|\.)(reddit\.com|redditmedia\.com|devvit\.net)$/.test(host);
      if (onReddit) {
        // Real Reddit: never silently fake a local game.
        patch({ phase: 'loading', initFailed: true });
        return;
      }
      const track = getDayTrack(utcDayString(new Date()));
      const stored = parseLocalResult(localStorage.getItem(`bellfall:${track.day}`));
      const streak = parseInt(localStorage.getItem('bellfall:streak') ?? '0', 10) || 0;
      const histogram = new Array<number>(10).fill(0);
      if (stored) histogram[Math.min(9, Math.floor(stored.score.total / 100))] = 1;
      patch({
        phase: stored && stored.locked ? 'result' : 'place',
        localMode: true,
        returned: stored !== null && stored.locked,
        track: toPublicTrack(track),
        placements: stored ? (stored.locked ? stored.placements : stored.lastPlacements) : [],
        simView: stored && stored.locked ? finalView(track, stored.placements) : null,
        result: stored
          ? {
              placements: stored.placements,
              score: stored.score,
              bellRung: stored.bellRung,
              rank: 1,
              totalPlayers: 1,
              streak: stored.streak,
              tier: stored.streak >= 3 ? 'Chainwright' : 'First Fall',
              replayCode: encodeReplayCode(stored.placements),
              attemptsUsed: stored.attemptsUsed,
              hintsUsed: stored.hintsUsed,
              attemptPenalty: stored.attemptPenalty,
              hintPenalty: stored.hintPenalty,
              locked: stored.locked,
            }
          : null,
        histogram,
        community: localCommunity(
          track,
          stored ? { placements: stored.placements, score: stored.score.total } : undefined
        ),
        playerCount: stored ? 1 : 0,
        streak,
        attemptsUsed: stored ? stored.attemptsUsed : 0,
        hintsUsed: stored ? stored.hintsUsed : 0,
        locked: stored ? stored.locked : false,
        lastPlacements: stored ? stored.lastPlacements : [],
        tomorrow: { name: getDayTrack(dayStringOf(dayNumberOf(track.day) + 1)).name },
      });
    }
    };
    loadInitRef.current = init;
    void init();
    return () => stopAnimation();
  }, [patch, stopAnimation]);

  const retryInit = useCallback(() => {
    patch({ phase: 'loading', initFailed: false, error: null });
    void loadInitRef.current();
  }, [patch]);

  // --- Placement editing ----------------------------------------------------
  const placeAt = useCallback(
    (x: number, _y: number): number | null => {
      const current = stateRef.current;
      if (current.phase !== 'place' || current.placements.length >= MAX_DOMINOES) return null;
      const qx = quantizeX(x);
      const platIdx = platformIndexAt(current.track.platforms, qx);
      if (platIdx < 0) {
        patch({ error: 'Tap on a platform to place a domino — gaps don’t hold dominoes.' });
        return null;
      }
      const hint = current.hint;
      const candidate: Placement =
        hint && Math.abs(qx - hint.x) <= 2.5 ? { x: hint.x, dir: hint.dir } : { x: qx, dir: 1 };
      if (!placementLegal(current.track.platforms, current.track.ball.x, current.placements, candidate)) {
        patch({ error: 'Too close — give each domino a little room, and keep clear of the ball.' });
        return null;
      }
      audioEngine.unlock();
      audioEngine.place();
      const placements = [...current.placements, candidate];
      patch({ placements, selected: placements.length - 1, hint: null, error: null, confirmTopple: false });
      return placements.length - 1;
    },
    [patch]
  );

  const moveDomino = useCallback(
    (index: number, x: number): void => {
      const current = stateRef.current;
      if (current.phase !== 'place') return;
      const qx = quantizeX(x);
      const existing = current.placements[index];
      if (!existing || existing.x === qx) return;
      const candidate: Placement = { x: qx, dir: existing.dir };
      const others = current.placements.filter((_, i) => i !== index);
      if (!placementLegal(current.track.platforms, current.track.ball.x, others, candidate)) return;
      const placements = current.placements.map((p, i) => (i === index ? candidate : p));
      patch({ placements, selected: index, confirmTopple: false });
    },
    [patch]
  );

  const flipDomino = useCallback(
    (index: number): void => {
      const current = stateRef.current;
      if (current.phase !== 'place') return;
      const existing = current.placements[index];
      if (!existing) return;
      audioEngine.unlock();
      audioEngine.flip();
      const placements = current.placements.map((p, i) =>
        i === index ? { ...p, dir: (p.dir === 1 ? -1 : 1) as 1 | -1 } : p
      );
      patch({ placements, selected: index });
    },
    [patch]
  );

  const removeDomino = useCallback(
    (index: number): void => {
      const current = stateRef.current;
      if (current.phase !== 'place') return;
      patch({
        placements: current.placements.filter((_, i) => i !== index),
        selected: null,
        confirmTopple: false,
      });
    },
    [patch]
  );

  const clearAll = useCallback(() => {
    if (stateRef.current.phase !== 'place') return;
    patch({ placements: [], selected: null, confirmTopple: false });
  }, [patch]);

  const selectDomino = useCallback(
    (index: number | null) => {
      patch({ selected: index });
    },
    [patch]
  );

  // --- Actions ----------------------------------------------------------------
  const solutionRef = useRef<Placement[] | null>(null);

  const localNextHint = useCallback((current: GameState): Placement | null => {
    if (!solutionRef.current) {
      const solved = solveTrack(fullTrack(current.track));
      solutionRef.current = solved ? solved.placements : getDayTrack(current.track.day).solution;
    }
    return (
      solutionRef.current.find(
        (s) => !current.placements.some((p) => Math.abs(p.x - s.x) <= 1.0)
      ) ?? null
    );
  }, []);

  const requestHint = useCallback(() => {
    const current = stateRef.current;
    if (current.phase !== 'place') return;
    // Practice hints are free and local; scored hints are server-served
    // and counted, so the 75-point penalty is enforceable.
    if (current.practice) {
      const next = localNextHint(current);
      if (!next) {
        patch({ hint: null, error: 'Your dominoes already cover a working chain — press Topple!' });
        return;
      }
      patch({ hint: next, error: null });
      return;
    }
    if (current.locked) return;
    if (current.hintsUsed >= MAX_HINTS) {
      patch({ error: 'No hints left today — practice hints are free after you lock.' });
      return;
    }
    if (current.localMode) {
      const next = localNextHint(current);
      if (!next) {
        patch({ hint: null, error: 'Your dominoes already cover a working chain — press Topple!' });
        return;
      }
      patch({ hint: next, hintsUsed: current.hintsUsed + 1, error: null });
      return;
    }
    void (async (): Promise<void> => {
      try {
        const res = await fetch('/api/hint', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ placements: current.placements }),
        });
        const data: HintResponse | { status: 'error'; message: string } = await res.json();
        if (!res.ok || !('hint' in data)) {
          throw new Error('message' in data ? data.message : 'Hint failed');
        }
        if (!data.hint) {
          patch({ hint: null, hintsUsed: data.hintsUsed, error: 'Your dominoes already cover a working chain — press Topple!' });
          return;
        }
        patch({ hint: data.hint, hintsUsed: data.hintsUsed, error: null });
      } catch (err) {
        patch({ error: err instanceof Error ? err.message : 'Hint failed — try again' });
      }
    })();
  }, [localNextHint, patch]);

  const topple = useCallback(() => {
    const current = stateRef.current;
    if (current.phase !== 'place' || current.placements.length === 0) return;
    // Guard the scored run: toppling with fewer than 5 dominoes uses an
    // attempt, so it takes a deliberate second tap.
    if (!current.practice && current.placements.length < MAX_DOMINOES && !current.confirmTopple) {
      patch({
        confirmTopple: true,
        error: `Topple with ${current.placements.length} domino${current.placements.length === 1 ? '' : 'es'}? This uses topple ${current.attemptsUsed + 1} of ${MAX_ATTEMPTS} — tap Topple again to confirm, or place more dominoes.`,
      });
      return;
    }
    audioEngine.unlock();
    startAnimation([...current.placements], current.practice ? 'practice' : 'scored', '');
  }, [patch, startAnimation]);

  /** Back to placement with the last attempt's dominoes, to adjust and re-topple. */
  const adjustAttempt = useCallback(() => {
    const current = stateRef.current;
    if (current.locked || current.attemptsUsed >= MAX_ATTEMPTS) return;
    stopAnimation();
    patch({
      phase: 'place',
      practice: false,
      placements: current.lastPlacements.length > 0 ? [...current.lastPlacements] : current.placements,
      selected: null,
      simView: null,
      hint: null,
      error: null,
      confirmTopple: false,
    });
  }, [patch, stopAnimation]);

  /** Lock the current best chain as today's final score. */
  const lockScore = useCallback(() => {
    const current = stateRef.current;
    if (current.locked || !current.result) return;
    if (current.localMode) {
      const track = getDayTrack(current.track.day);
      const stored: StoredLocalResult = {
        placements: current.result.placements,
        score: current.result.score,
        bellRung: current.result.bellRung,
        streak: current.streak,
        attemptsUsed: current.attemptsUsed,
        hintsUsed: current.hintsUsed,
        locked: true,
        attemptPenalty: current.result.attemptPenalty,
        hintPenalty: current.result.hintPenalty,
        lastPlacements: current.lastPlacements,
        lastAttempt: current.lastAttempt,
      };
      try {
        localStorage.setItem(`bellfall:${track.day}`, JSON.stringify(stored));
      } catch {
        // Preview storage is best-effort.
      }
      patch({
        locked: true,
        result: { ...current.result, locked: true },
        placements: current.result.placements,
        simView: finalView(fullTrack(current.track), current.result.placements),
      });
      return;
    }
    patch({ submitting: true, error: null });
    void (async (): Promise<void> => {
      try {
        const res = await fetch('/api/lock', { method: 'POST' });
        const data: LockResponse | { status: 'error'; message: string } = await res.json();
        if (!res.ok || !('result' in data)) {
          throw new Error('message' in data ? data.message : 'Lock failed');
        }
        patch({
          submitting: false,
          locked: true,
          returned: true,
          result: data.result,
          placements: data.result.placements,
          histogram: data.histogram,
          community: data.community,
          playerCount: data.community.playerCount,
          simView: finalView(fullTrack(current.track), data.result.placements),
        });
      } catch (err) {
        patch({
          submitting: false,
          error: err instanceof Error ? err.message : 'Lock failed — try again',
        });
      }
    })();
  }, [patch]);

  const playAgain = useCallback(() => {
    stopAnimation();
    patch({
      phase: 'place',
      practice: true,
      practiceScore: null,
      placements: [],
      selected: null,
      simView: null,
      error: null,
    });
  }, [patch, stopAnimation]);

  const exitPractice = useCallback(() => {
    const current = stateRef.current;
    stopAnimation();
    patch({
      phase: 'result',
      practice: false,
      practiceScore: null,
      placements: current.result ? current.result.placements : current.placements,
      simView: current.result
        ? finalView(fullTrack(current.track), current.result.placements)
        : null,
    });
  }, [patch, stopAnimation]);

  const watchChain = useCallback(
    (placements: Placement[], label: string) => {
      audioEngine.unlock();
      startAnimation(placements, 'ghost', label);
    },
    [startAnimation]
  );

  const watchReplay = useCallback(
    async (code: string): Promise<boolean> => {
      const current = stateRef.current;
      patch({ error: null });
      const resolve = async (): Promise<Placement[] | null> => {
        if (current.localMode) {
          const decoded = decodeReplayCode(code);
          if (!decoded) return null;
          const track = getDayTrack(current.track.day);
          return validatePlacements(track, decoded) ? null : decoded;
        }
        const res = await fetch('/api/replay', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        });
        const data: ReplayResponse | { status: 'error'; message: string } = await res.json();
        if (!res.ok || !('placements' in data)) {
          throw new Error('message' in data ? data.message : 'Invalid code');
        }
        return data.placements;
      };
      try {
        const placements = await resolve();
        if (!placements) {
          patch({ error: 'That replay code didn’t topple — check the letters and try again' });
          return false;
        }
        audioEngine.unlock();
        startAnimation(placements, 'replay', `Replay ${code.trim().toUpperCase()}`);
        return true;
      } catch (err) {
        patch({ error: err instanceof Error ? err.message : 'That replay code is not valid' });
        return false;
      }
    },
    [patch, startAnimation]
  );

  const backToResult = useCallback(() => {
    const current = stateRef.current;
    stopAnimation();
    patch({
      phase: 'result',
      animKind: 'scored',
      watchLabel: '',
      placements: current.result ? current.result.placements : current.placements,
      simView: current.result
        ? finalView(fullTrack(current.track), current.result.placements)
        : current.simView,
    });
  }, [patch, stopAnimation]);

  const toggleMute = useCallback(() => {
    const next = !stateRef.current.muted;
    audioEngine.setMuted(next);
    patch({ muted: next });
  }, [patch]);

  return {
    ...state,
    retryInit,
    placeAt,
    moveDomino,
    flipDomino,
    removeDomino,
    clearAll,
    selectDomino,
    topple,
    requestHint,
    adjustAttempt,
    lockScore,
    skipAnimation,
    playAgain,
    exitPractice,
    watchChain,
    watchReplay,
    backToResult,
    toggleMute,
  } as const;
};
