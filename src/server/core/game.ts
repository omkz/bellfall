import { context, redis, reddit } from '@devvit/web/server';
import type {
  AttemptOutcome,
  AttemptState,
  CommunityPayload,
  MyResult,
  PublicTrack,
  TopChain,
} from '../../shared/api';
import { HINT_PENALTY, MAX_ATTEMPTS, MAX_HINTS, penalizeScore, penalizedBreakdown } from '../../shared/attempts';
import { runSim, scoreRun, type ScoreBreakdown } from '../../shared/sim';
import { getDayTrack, seedChains } from '../../shared/solve';
import {
  dayNumberOf,
  dayStringOf,
  encodeReplayCode,
  shareText,
  utcDayString,
  type Placement,
  type Track,
} from '../../shared/track';

// 30 days: demo-day state (scores, chains, heatmap) must survive the
// judging period (2026-12-09 to 2026-12-16), not just the submission deadline.
const DAY_KEY_TTL_SECONDS = 30 * 24 * 60 * 60;

export const todayUtc = (): string => utcDayString(new Date());

/** The day this post belongs to (bound at creation via postData), else today. */
export const postDay = (): string => {
  const data = context.postData;
  if (data && typeof data === 'object' && 'day' in data) {
    const day = data.day;
    if (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  }
  return todayUtc();
};

export const userKey = (): string | null => {
  if (context.userId) return context.userId;
  if (context.loid) return `loid:${context.loid}`;
  return null;
};

export const toPublicTrack = (track: Track): PublicTrack => ({
  day: track.day,
  name: track.name,
  platforms: track.platforms,
  starterX: track.starterX,
  starterPlatform: track.starterPlatform,
  ball: track.ball,
  bell: track.bell,
  parTime: track.parTime,
});

const keys = {
  /** Attempt counter (1..MAX_ATTEMPTS), incremented atomically per topple. */
  played: (day: string, user: string) => `day:${day}:played:${user}`,
  hints: (day: string, user: string) => `day:${day}:hints:${user}`,
  locked: (day: string, user: string) => `day:${day}:locked:${user}`,
  last: (day: string, user: string) => `day:${day}:last:${user}`,
  result: (day: string, user: string) => `day:${day}:result:${user}`,
  scores: (day: string) => `day:${day}:scores`,
  heatmap: (day: string) => `day:${day}:heatmap`,
  count: (day: string) => `day:${day}:count`,
  streak: (user: string) => `user:${user}:streak`,
  shared: (day: string, user: string) => `day:${day}:shared:${user}`,
  lastDay: (user: string) => `user:${user}:lastDay`,
  totalScore: (user: string) => `user:${user}:totalScore`,
  post: (day: string) => `post:${day}`,
  pinnedComment: (day: string) => `post:${day}:pinnedComment`,
};

type StoredResult = {
  placements: Placement[];
  /** Components are raw; total is the penalized (locked) total. */
  score: ScoreBreakdown;
  bellRung: boolean;
  /** Attempt (1-based) that produced this best result. */
  attempt: number;
  attemptPenalty: number;
  hintPenalty: number;
  hintsUsed: number;
};

export const tierFor = (streak: number, totalScore: number): string => {
  if (streak >= 14 || totalScore >= 16000) return 'Bellkeeper';
  if (streak >= 7 || totalScore >= 7000) return 'Bellringer';
  if (streak >= 3 || totalScore >= 2500) return 'Chainwright';
  return 'First Fall';
};

const parseStoredResult = (raw: string | undefined): StoredResult | null => {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object') return null;
    if (!('placements' in parsed) || !('score' in parsed)) return null;
    const placementsRaw: unknown = parsed.placements;
    const score: unknown = parsed.score;
    if (!Array.isArray(placementsRaw)) return null;
    const placements: Placement[] = [];
    for (const entry of placementsRaw) {
      if (entry === null || typeof entry !== 'object') return null;
      if (!('x' in entry) || !('dir' in entry)) return null;
      const x: unknown = Reflect.get(entry, 'x');
      const dir: unknown = Reflect.get(entry, 'dir');
      if (typeof x !== 'number' || (dir !== 1 && dir !== -1)) return null;
      placements.push({ x, dir });
    }
    if (score === null || typeof score !== 'object') return null;
    const numberField = (obj: object, field: string): number | null => {
      if (!(field in obj)) return null;
      const value: unknown = Reflect.get(obj, field);
      return typeof value === 'number' ? value : null;
    };
    const reach = numberField(score, 'reach');
    const bell = numberField(score, 'bell');
    const chain = numberField(score, 'chain');
    const efficiency = numberField(score, 'efficiency');
    const total = numberField(score, 'total');
    if (reach === null || bell === null || chain === null || efficiency === null || total === null) {
      return null;
    }
    const optNum = (field: string): number => {
      if (!(field in parsed)) return 0;
      const v: unknown = Reflect.get(parsed, field);
      return typeof v === 'number' ? v : 0;
    };
    return {
      placements,
      score: { reach, bell, chain, efficiency, total },
      bellRung: 'bellRung' in parsed && parsed.bellRung === true,
      attempt: optNum('attempt') || 1,
      attemptPenalty: optNum('attemptPenalty'),
      hintPenalty: optNum('hintPenalty'),
      hintsUsed: optNum('hintsUsed'),
    };
  } catch {
    return null;
  }
};

export const getPlayerCount = async (day: string): Promise<number> => {
  const count = await redis.get(keys.count(day));
  return count ? parseInt(count, 10) : 0;
};

export const getStreak = async (user: string): Promise<number> => {
  const streak = await redis.get(keys.streak(user));
  return streak ? parseInt(streak, 10) : 0;
};

const rankOf = async (day: string, user: string): Promise<{ rank: number; totalPlayers: number }> => {
  const [totalPlayers, ascRank] = await Promise.all([
    redis.zCard(keys.scores(day)),
    redis.zRank(keys.scores(day), user),
  ]);
  const rank = ascRank === undefined ? totalPlayers : totalPlayers - ascRank;
  return { rank: Math.max(rank, 1), totalPlayers };
};

const getAttemptsUsed = async (day: string, user: string): Promise<number> => {
  const raw = await redis.get(keys.played(day, user));
  return raw ? Math.min(parseInt(raw, 10), MAX_ATTEMPTS) : 0;
};

const getHintsUsed = async (day: string, user: string): Promise<number> => {
  const raw = await redis.get(keys.hints(day, user));
  return raw ? Math.min(parseInt(raw, 10), MAX_HINTS) : 0;
};

const isLocked = async (day: string, user: string): Promise<boolean> =>
  (await redis.get(keys.locked(day, user))) !== undefined;

export const buildResult = async (
  day: string,
  user: string,
  stored: StoredResult
): Promise<MyResult> => {
  const [{ rank, totalPlayers }, streak, totalScoreRaw, attemptsUsed, hintsUsed, locked] =
    await Promise.all([
      rankOf(day, user),
      getStreak(user),
      redis.get(keys.totalScore(user)),
      getAttemptsUsed(day, user),
      getHintsUsed(day, user),
      isLocked(day, user),
    ]);
  const totalScore = totalScoreRaw ? parseInt(totalScoreRaw, 10) : stored.score.total;
  return {
    placements: stored.placements,
    score: stored.score,
    bellRung: stored.bellRung,
    rank,
    totalPlayers,
    streak,
    tier: tierFor(streak, totalScore),
    replayCode: encodeReplayCode(stored.placements),
    attemptsUsed: Math.max(attemptsUsed, stored.attempt),
    hintsUsed,
    attemptPenalty: stored.attemptPenalty,
    hintPenalty: stored.hintPenalty,
    locked,
  };
};

/** Resume state for init: attempts/hints used, locked flag, best + last chain. */
export const getAttemptState = async (day: string, user: string): Promise<AttemptState> => {
  const [attemptsUsed, hintsUsed, locked, best, lastRaw] = await Promise.all([
    getAttemptsUsed(day, user),
    getHintsUsed(day, user),
    isLocked(day, user),
    getMyResult(day, user),
    redis.get(keys.last(day, user)),
  ]);
  let lastPlacements: Placement[] = best ? best.placements : [];
  if (lastRaw) {
    try {
      const parsed: unknown = JSON.parse(lastRaw);
      if (Array.isArray(parsed)) {
        const placements: Placement[] = [];
        for (const entry of parsed) {
          if (entry !== null && typeof entry === 'object' && 'x' in entry && 'dir' in entry) {
            const x: unknown = Reflect.get(entry, 'x');
            const dir: unknown = Reflect.get(entry, 'dir');
            if (typeof x === 'number' && (dir === 1 || dir === -1)) placements.push({ x, dir });
          }
        }
        if (placements.length > 0) lastPlacements = placements;
      }
    } catch {
      // Fall back to the best chain's placements.
    }
  }
  return { attemptsUsed, hintsUsed, locked, best, lastPlacements };
};

export const getMyResult = async (day: string, user: string): Promise<MyResult | null> => {
  const stored = parseStoredResult(await redis.get(keys.result(day, user)));
  if (!stored) return null;
  return buildResult(day, user, stored);
};

export const getHistogram = async (day: string): Promise<number[]> => {
  const entries = await redis.zRange(keys.scores(day), 0, -1, { by: 'rank' });
  const histogram = new Array<number>(10).fill(0);
  for (const entry of entries) {
    const bucket = Math.min(9, Math.max(0, Math.floor(entry.score / 100)));
    histogram[bucket] = (histogram[bucket] ?? 0) + 1;
  }
  return histogram;
};

const HEATMAP_BINS = 50;

export const buildCommunity = async (day: string, track: Track): Promise<CommunityPayload> => {
  const [heatmapRaw, playerCount, topEntries] = await Promise.all([
    redis.hGetAll(keys.heatmap(day)),
    getPlayerCount(day),
    redis.zRange(keys.scores(day), 0, 11, { by: 'rank', reverse: true }),
  ]);

  const heatmap = new Array<number>(HEATMAP_BINS).fill(0);
  for (let bin = 0; bin < HEATMAP_BINS; bin++) {
    heatmap[bin] = parseInt(heatmapRaw[String(bin)] ?? '0', 10);
  }

  const topChains: TopChain[] = [];
  const seen = new Set<string>();
  for (const entry of topEntries) {
    if (topChains.length >= 3) break;
    const stored = parseStoredResult(await redis.get(keys.result(day, entry.member)));
    if (!stored) continue;
    const signature = stored.placements.map((p) => `${p.x}:${p.dir}`).join(',');
    if (seen.has(signature)) continue;
    seen.add(signature);
    topChains.push({
      placements: stored.placements,
      score: stored.score.total,
      label: topChains.length === 0 ? "Today's best chain" : `Chain #${topChains.length + 1}`,
    });
  }

  // Seed chains keep the first player's result screen alive; they are
  // labeled honestly and never counted as players.
  if (topChains.length < 3) {
    for (const seed of seedChains(track)) {
      if (topChains.length >= 3) break;
      const run = runSim(track, seed);
      topChains.push({
        placements: seed,
        score: scoreRun(track, seed, run).total,
        label: 'Seed chain',
      });
    }
  }

  const label =
    playerCount === 0
      ? 'Seed chains — be the first to topple today'
      : playerCount < 3
        ? `Seed chains + ${playerCount} toppler${playerCount === 1 ? '' : 's'} today`
        : `${playerCount} topplers on today's track`;

  return { topChains, heatmap, playerCount, label };
};

export type SubmitOutcome =
  | { kind: 'attempt'; result: MyResult; attempt: AttemptOutcome; locked: boolean }
  | { kind: 'duplicate'; result: MyResult };

const applyFlair = async (result: MyResult): Promise<void> => {
  const username = context.username;
  if (!username) return;
  try {
    await reddit.setUserFlair({
      subredditName: context.subredditName,
      username,
      text: `Bellfall · ${result.tier}`,
    });
  } catch (error) {
    console.error('Failed to set flair (non-fatal):', error);
  }
};

const heatmapBin = (x: number): string =>
  String(Math.min(HEATMAP_BINS - 1, Math.floor(x / 2)));

/**
 * One scored topple in the 3-attempt ladder. The server re-runs the
 * identical deterministic simulation, applies the attempt penalty and the
 * server-counted hint penalty, and keeps the best penalized chain as the
 * player's result. The third topple auto-locks; earlier topples lock only
 * via lockResult. Leaderboard, heatmap, count, streak, and lifetime score
 * track the current best, so abandoning mid-ladder still leaves a fair,
 * final-looking score.
 */
export const submitPlacements = async (
  day: string,
  user: string,
  placements: Placement[]
): Promise<SubmitOutcome> => {
  if (await isLocked(day, user)) {
    const existing = await getMyResult(day, user);
    if (existing) return { kind: 'duplicate', result: existing };
  }

  // Atomic attempt counter: concurrent submits cannot share an attempt slot.
  const attempt = await redis.incrBy(keys.played(day, user), 1);
  await redis.expire(keys.played(day, user), DAY_KEY_TTL_SECONDS);
  if (attempt > MAX_ATTEMPTS) {
    const existing = await getMyResult(day, user);
    if (existing) return { kind: 'duplicate', result: existing };
    throw new Error('attempt counter tripped without a stored result');
  }

  const track = getDayTrack(day);
  const run = runSim(track, placements);
  const rawScore = scoreRun(track, placements, run);
  const hintsUsed = await getHintsUsed(day, user);
  const penalized = penalizeScore(rawScore, attempt - 1, hintsUsed);

  const previousBest = parseStoredResult(await redis.get(keys.result(day, user)));
  const isBest = !previousBest || penalized.total > previousBest.score.total;
  const stored: StoredResult = isBest
    ? {
        placements,
        score: penalizedBreakdown(penalized),
        bellRung: run.bellRung,
        attempt,
        attemptPenalty: penalized.attemptPenalty,
        hintPenalty: penalized.hintPenalty,
        hintsUsed,
      }
    : previousBest;

  const locked = attempt >= MAX_ATTEMPTS;
  const writes: Promise<unknown>[] = [
    redis.set(keys.last(day, user), JSON.stringify(placements)),
    redis.expire(keys.last(day, user), DAY_KEY_TTL_SECONDS),
  ];

  if (isBest) {
    writes.push(redis.set(keys.result(day, user), JSON.stringify(stored)));
    writes.push(redis.zAdd(keys.scores(day), { member: user, score: penalized.total }));
    writes.push(redis.expire(keys.result(day, user), DAY_KEY_TTL_SECONDS));
    writes.push(redis.expire(keys.scores(day), DAY_KEY_TTL_SECONDS));
    writes.push(redis.expire(keys.heatmap(day), DAY_KEY_TTL_SECONDS));
    const delta = penalized.total - (previousBest ? previousBest.score.total : 0);
    writes.push(redis.incrBy(keys.totalScore(user), delta));
    // Heatmap tracks current best chains: move this player's bins.
    if (previousBest) {
      for (const p of previousBest.placements) {
        writes.push(redis.hIncrBy(keys.heatmap(day), heatmapBin(p.x), -1));
      }
    }
    for (const p of placements) {
      writes.push(redis.hIncrBy(keys.heatmap(day), heatmapBin(p.x), 1));
    }
  }

  if (attempt === 1) {
    const yesterday = dayStringOf(dayNumberOf(day) - 1);
    const [lastDay, previousStreak] = await Promise.all([
      redis.get(keys.lastDay(user)),
      getStreak(user),
    ]);
    // Playing an older post after a newer day must not rewind the streak:
    // day strings (YYYY-MM-DD) compare chronologically.
    const isOlderDay = lastDay !== undefined && day < lastDay;
    const streak = isOlderDay ? previousStreak : lastDay === yesterday ? previousStreak + 1 : 1;
    writes.push(redis.incrBy(keys.count(day), 1));
    writes.push(redis.expire(keys.count(day), DAY_KEY_TTL_SECONDS));
    writes.push(redis.set(keys.streak(user), String(streak)));
    if (!isOlderDay) writes.push(redis.set(keys.lastDay(user), day));
  }

  if (locked) {
    writes.push(redis.set(keys.locked(day, user), '1'));
    writes.push(redis.expire(keys.locked(day, user), DAY_KEY_TTL_SECONDS));
  }

  await Promise.all(writes);
  const result = await buildResult(day, user, stored);
  if (locked) await applyFlair(result);

  return {
    kind: 'attempt',
    result,
    locked,
    attempt: {
      attempt,
      rawTotal: rawScore.total,
      finalTotal: penalized.total,
      bellRung: run.bellRung,
      isBest,
      attemptPenalty: penalized.attemptPenalty,
      hintPenalty: penalized.hintPenalty,
    },
  };
};

export type LockOutcome =
  | { kind: 'locked'; result: MyResult }
  | { kind: 'duplicate'; result: MyResult }
  | { kind: 'no-result' };

/** Lock the current best chain as today's final score (early finish). */
export const lockResult = async (day: string, user: string): Promise<LockOutcome> => {
  const existing = await getMyResult(day, user);
  if (!existing) return { kind: 'no-result' };
  if (await isLocked(day, user)) return { kind: 'duplicate', result: existing };
  await redis.set(keys.locked(day, user), '1');
  await redis.expire(keys.locked(day, user), DAY_KEY_TTL_SECONDS);
  const result = await buildResult(day, user, parseStoredResult(await redis.get(keys.result(day, user)))!);
  await applyFlair(result);
  return { kind: 'locked', result };
};

export type HintOutcome =
  | { kind: 'hint'; hint: Placement | null; hintsUsed: number; hintPenalty: number }
  | { kind: 'locked' }
  | { kind: 'exhausted'; hintsUsed: number };

/**
 * Server-served hint: returns the next centered solver placement the
 * player's chain does not already cover, and counts it server-side so the
 * 75-point penalty is enforceable. A hint that finds nothing to suggest
 * is not charged.
 */
export const requestHint = async (
  day: string,
  user: string,
  placements: Placement[]
): Promise<HintOutcome> => {
  if (await isLocked(day, user)) return { kind: 'locked' };
  const track = getDayTrack(day);
  const next = track.solution.find(
    (s) => !placements.some((p) => Math.abs(p.x - s.x) <= 1.0)
  );
  if (!next) {
    const hintsUsed = await getHintsUsed(day, user);
    return { kind: 'hint', hint: null, hintsUsed, hintPenalty: hintsUsed * HINT_PENALTY };
  }
  const hintsUsed = await redis.incrBy(keys.hints(day, user), 1);
  await redis.expire(keys.hints(day, user), DAY_KEY_TTL_SECONDS);
  if (hintsUsed > MAX_HINTS) {
    await redis.incrBy(keys.hints(day, user), -1);
    return { kind: 'exhausted', hintsUsed: MAX_HINTS };
  }
  return { kind: 'hint', hint: next, hintsUsed, hintPenalty: hintsUsed * HINT_PENALTY };
};

export const markPostCreated = async (day: string, postId: string): Promise<void> => {
  await redis.set(keys.post(day), postId);
};

export const hasPostForDay = async (day: string): Promise<boolean> => {
  return (await redis.get(keys.post(day))) !== undefined;
};

export const getPostIdForDay = async (day: string): Promise<string | undefined> => {
  return redis.get(keys.post(day));
};

/**
 * The app-created pinned comment under today's post. Player replay codes
 * are posted as replies to it (the sharing pattern Reddit's DevRel team
 * recommends for daily games: one pinned comment, scores as replies —
 * top-level score comments block later app publishing). Stored at post
 * creation; absent on posts created before this existed.
 */
export const setPinnedComment = async (day: string, commentId: string): Promise<void> => {
  await redis.set(keys.pinnedComment(day), commentId);
};

export const getPinnedComment = async (day: string): Promise<string | undefined> => {
  return redis.get(keys.pinnedComment(day));
};

export type ShareOutcome =
  | { kind: 'posted'; commentId: string }
  | { kind: 'duplicate' }
  | { kind: 'no-result' }
  | { kind: 'failed' };

/**
 * Posts the player's replay code to this post's comments AS the player
 * (runAs: 'USER'), so the comment loop is one tap instead of copy-paste.
 * The text is built server-side from the stored result — the client never
 * supplies comment text. Any failure (declined permission prompt, API
 * error) returns 'failed' and releases the guard so the client can fall
 * back to copy-to-clipboard and the player can retry.
 */
export const shareResultAsComment = async (day: string, user: string): Promise<ShareOutcome> => {
  const postId = context.postId;
  if (!postId) return { kind: 'failed' };

  const result = await getMyResult(day, user);
  if (!result) return { kind: 'no-result' };

  // Atomic guard: one shared comment per player per day, double-tap safe.
  const attempts = await redis.incrBy(keys.shared(day, user), 1);
  await redis.expire(keys.shared(day, user), DAY_KEY_TTL_SECONDS);
  if (attempts > 1) return { kind: 'duplicate' };

  const track = getDayTrack(day);
  const text = [
    `🔔 ${shareText(track.name, result.score.total, result.replayCode, result.streak)}`,
    '',
    'Watch my chain: open the game above, tap "Watch a replay", and paste my code — then beat it with your own five dominoes.',
  ].join('\n');

  try {
    // Reply under the day's pinned comment when there is one (DevRel's
    // recommended pattern); fall back to a top-level comment on the post
    // for older posts or if the pinned comment is gone.
    const pinnedId = await getPinnedComment(day);
    const isCommentId = (id: string): id is `t1_${string}` => id.startsWith('t1_');
    if (pinnedId && isCommentId(pinnedId)) {
      try {
        const comment = await reddit.submitComment({
          id: pinnedId,
          text,
          runAs: 'USER',
        });
        return { kind: 'posted', commentId: comment.id };
      } catch (error) {
        console.error('Pinned-comment reply failed, retrying top-level:', error);
      }
    }
    const comment = await reddit.submitComment({ id: postId, text, runAs: 'USER' });
    return { kind: 'posted', commentId: comment.id };
  } catch (error) {
    console.error('Share-as-user comment failed (client falls back to copy):', error);
    await redis.incrBy(keys.shared(day, user), -1);
    return { kind: 'failed' };
  }
};
