import type { ScoreBreakdown } from './sim';
import type { Placement, Platform } from './track';

export type PublicTrack = {
  day: string;
  name: string;
  platforms: Platform[];
  starterX: number;
  starterPlatform: number;
  ball: { x: number; platform: number };
  bell: { x: number; y: number; platform: number };
  parTime: number;
};

export type TopChain = {
  placements: Placement[];
  score: number;
  /** e.g. "Today's best chain" or "Seed chain". */
  label: string;
};

export type CommunityPayload = {
  /** Up to 3 highest-scoring chains today (seed chains fill empty slots). */
  topChains: TopChain[];
  /** Placement counts per 2-unit bin (50 bins across the 100-unit track). */
  heatmap: number[];
  playerCount: number;
  /** Honest label, e.g. "Seed chains + 12 topplers today". */
  label: string;
};

export type MyResult = {
  placements: Placement[];
  /** Components are the raw physics score; total is after penalties. */
  score: ScoreBreakdown;
  bellRung: boolean;
  rank: number;
  totalPlayers: number;
  streak: number;
  tier: string;
  replayCode: string;
  /** Scored topples used today (1–3). */
  attemptsUsed: number;
  /** Server-served hints used today. */
  hintsUsed: number;
  attemptPenalty: number;
  hintPenalty: number;
  /** True once the player locked (or used all 3 topples). */
  locked: boolean;
};

/** Resume state for a player mid-ladder (attempts used, not yet locked). */
export type AttemptState = {
  attemptsUsed: number;
  hintsUsed: number;
  locked: boolean;
  /** Best penalized result so far, if any attempt has been made. */
  best: MyResult | null;
  /** Placements of the most recent attempt, for adjustment. */
  lastPlacements: Placement[];
};

export type InitResponse = {
  type: 'init';
  postId: string;
  username: string;
  track: PublicTrack;
  playerCount: number;
  /** True when today's score is locked (no topples remain or locked early). */
  hasPlayed: boolean;
  myResult: MyResult | null;
  attemptState: AttemptState;
  histogram: number[];
  streak: number;
  community: CommunityPayload;
  tomorrow: { name: string };
};

export type AttemptOutcome = {
  /** 1-based attempt number just used. */
  attempt: number;
  rawTotal: number;
  finalTotal: number;
  bellRung: boolean;
  /** True when this attempt became the player's best. */
  isBest: boolean;
  attemptPenalty: number;
  hintPenalty: number;
};

export type SubmitResponse = {
  type: 'submit';
  /** True when the day was already locked; result is the locked result. */
  alreadyPlayed: boolean;
  locked: boolean;
  attemptsUsed: number;
  attemptsLeft: number;
  attempt: AttemptOutcome | null;
  result: MyResult;
  /** 10 buckets of 100 points: histogram[i] = players scoring in [i*100, i*100+100). */
  histogram: number[];
  community: CommunityPayload;
};

export type LockResponse = {
  type: 'lock';
  result: MyResult;
  histogram: number[];
  community: CommunityPayload;
};

export type HintResponse = {
  type: 'hint';
  /** Next solver placement to try, or null when the chain already covers it. */
  hint: Placement | null;
  hintsUsed: number;
  /** Total hint penalty now owed (hintsUsed × 75). */
  hintPenalty: number;
};

export type CommunityResponse = {
  type: 'community';
  community: CommunityPayload;
};

export type ReplayResponse = {
  type: 'replay';
  placements: Placement[];
  /** What this chain would score today (server-computed preview). */
  previewScore: ScoreBreakdown;
};

export type ShareCommentResponse = {
  type: 'share-comment';
  /** True when this player already posted today's code (no second comment made). */
  alreadyShared: boolean;
  commentId?: string;
};

export type ErrorResponse = {
  status: 'error';
  message: string;
};
