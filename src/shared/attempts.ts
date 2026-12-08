// Bellfall attempt ladder + hint economy (v2.1).
//
// Why: a single scored Topple made the daily a one-guess physics exam —
// our own first playtester rang nothing on attempt one and asked for a
// cheat, and every chain-reaction competitor allows iteration (Clink-Works
// runs again inside a timed attempt and charges +30s per hint). Bellfall
// now gives three topples a day. Later topples and hints cost points, so
// a clean first chain still wins, but a near-miss can be adjusted into a
// bell ring instead of ending the day. Your locked score is your best
// penalized attempt. Hints are served by the server (which counts them),
// so the penalty cannot be edited away on the client.

import type { ScoreBreakdown } from './sim';

export const MAX_ATTEMPTS = 3;

/** Points subtracted from attempt 1, 2, 3 (index 0 = first topple). */
export const ATTEMPT_PENALTIES: readonly number[] = [0, 60, 120];

/** Points subtracted per server-served hint used in scored play. */
export const HINT_PENALTY = 75;

export const MAX_HINTS = 5;

export type PenalizedScore = {
  /** Raw physics score before penalties (components sum to this). */
  raw: ScoreBreakdown;
  attemptPenalty: number;
  hintPenalty: number;
  /** Final total: raw.total − attemptPenalty − hintPenalty, floored at 0. */
  total: number;
};

export const penalizeScore = (
  raw: ScoreBreakdown,
  attemptIndex: number,
  hintsUsed: number
): PenalizedScore => {
  const attemptPenalty = ATTEMPT_PENALTIES[Math.min(attemptIndex, MAX_ATTEMPTS - 1)] ?? 0;
  const hintPenalty = HINT_PENALTY * Math.min(Math.max(hintsUsed, 0), MAX_HINTS);
  return {
    raw,
    attemptPenalty,
    hintPenalty,
    total: Math.max(0, raw.total - attemptPenalty - hintPenalty),
  };
};

/** ScoreBreakdown whose total is the penalized total (components stay raw). */
export const penalizedBreakdown = (penalized: PenalizedScore): ScoreBreakdown => ({
  ...penalized.raw,
  total: penalized.total,
});

/** Penalty the NEXT topple will carry, given attempts already used. */
export const nextAttemptPenalty = (attemptsUsed: number): number =>
  ATTEMPT_PENALTIES[Math.min(attemptsUsed, MAX_ATTEMPTS - 1)] ?? 0;
