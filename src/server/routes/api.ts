import { Hono } from 'hono';
import { context } from '@devvit/web/server';
import type {
  CommunityResponse,
  ErrorResponse,
  HintResponse,
  InitResponse,
  LockResponse,
  ReplayResponse,
  ShareCommentResponse,
  SubmitResponse,
} from '../../shared/api';
import { MAX_ATTEMPTS } from '../../shared/attempts';
import { scorePlacements } from '../../shared/sim';
import { getDayTrack } from '../../shared/solve';
import {
  dayNumberOf,
  dayStringOf,
  decodeReplayCode,
  parsePlacements,
  trackNameFor,
  validatePlacements,
} from '../../shared/track';
import {
  buildCommunity,
  getAttemptState,
  getHistogram,
  getMyResult,
  getPlayerCount,
  getStreak,
  lockResult,
  postDay,
  requestHint,
  shareResultAsComment,
  submitPlacements,
  toPublicTrack,
  userKey,
} from '../core/game';

export const api = new Hono();

const error = (message: string): ErrorResponse => ({ status: 'error', message });

api.get('/init', async (c) => {
  const { postId } = context;
  if (!postId) return c.json(error('postId is required but missing from context'), 400);

  try {
    const day = postDay();
    const track = getDayTrack(day);
    const user = userKey();

    const [playerCount, community, myResult, streak, histogram, attemptState] = await Promise.all([
      getPlayerCount(day),
      buildCommunity(day, track),
      user ? getMyResult(day, user) : Promise.resolve(null),
      user ? getStreak(user) : Promise.resolve(0),
      getHistogram(day),
      user
        ? getAttemptState(day, user)
        : Promise.resolve({ attemptsUsed: 0, hintsUsed: 0, locked: false, best: null, lastPlacements: [] }),
    ]);

    return c.json<InitResponse>({
      type: 'init',
      postId,
      username: context.username ?? 'anonymous',
      track: toPublicTrack(track),
      playerCount,
      hasPlayed: attemptState.locked,
      myResult: attemptState.locked ? myResult : null,
      attemptState,
      histogram,
      streak,
      community,
      tomorrow: { name: trackNameFor(dayStringOf(dayNumberOf(day) + 1)) },
    });
  } catch (err) {
    console.error('API Init Error:', err);
    return c.json(error('Initialization failed'), 400);
  }
});

type SubmitBody = {
  day?: unknown;
  placements?: unknown;
};

api.post('/submit', async (c) => {
  const user = userKey();
  if (!user) return c.json(error('Log in to Reddit to topple today’s bell'), 401);

  const body = await c.req.json<SubmitBody>().catch((): SubmitBody => ({}));
  const day = postDay();
  if (body.day !== day) {
    return c.json(error('This chain is for a different day — refresh the post'), 400);
  }
  const placements = parsePlacements(body.placements);
  if (!placements) return c.json(error('placements must be an array of {x, dir}'), 400);
  const track = getDayTrack(day);
  const invalid = validatePlacements(track, placements);
  if (invalid) return c.json(error(invalid), 400);

  try {
    const outcome = await submitPlacements(day, user, placements);
    const [histogram, community] = await Promise.all([
      getHistogram(day),
      buildCommunity(day, track),
    ]);
    return c.json<SubmitResponse>({
      type: 'submit',
      alreadyPlayed: outcome.kind === 'duplicate',
      locked: outcome.kind === 'duplicate' ? true : outcome.locked,
      attemptsUsed: outcome.result.attemptsUsed,
      attemptsLeft: Math.max(0, MAX_ATTEMPTS - outcome.result.attemptsUsed),
      attempt: outcome.kind === 'attempt' ? outcome.attempt : null,
      result: outcome.result,
      histogram,
      community,
    });
  } catch (err) {
    console.error('API Submit Error:', err);
    return c.json(error('Submit failed'), 400);
  }
});

api.post('/lock', async (c) => {
  const user = userKey();
  if (!user) return c.json(error('Log in to Reddit to topple today’s bell'), 401);
  try {
    const day = postDay();
    const outcome = await lockResult(day, user);
    if (outcome.kind === 'no-result') {
      return c.json(error('Topple once first, then lock your score'), 400);
    }
    const [histogram, community] = await Promise.all([
      getHistogram(day),
      buildCommunity(day, getDayTrack(day)),
    ]);
    return c.json<LockResponse>({
      type: 'lock',
      result: outcome.result,
      histogram,
      community,
    });
  } catch (err) {
    console.error('API Lock Error:', err);
    return c.json(error('Lock failed'), 400);
  }
});

type HintBody = {
  placements?: unknown;
};

api.post('/hint', async (c) => {
  const user = userKey();
  if (!user) return c.json(error('Log in to Reddit to topple today’s bell'), 401);
  const body = await c.req.json<HintBody>().catch((): HintBody => ({}));
  const placements = parsePlacements(body.placements);
  if (!placements) return c.json(error('placements must be an array of {x, dir}'), 400);
  try {
    const outcome = await requestHint(postDay(), user, placements);
    if (outcome.kind === 'locked') {
      return c.json(error('Today’s score is locked — hints are free in practice'), 400);
    }
    if (outcome.kind === 'exhausted') {
      return c.json(error('No hints left today — practice hints are free after you lock'), 400);
    }
    return c.json<HintResponse>({
      type: 'hint',
      hint: outcome.hint,
      hintsUsed: outcome.hintsUsed,
      hintPenalty: outcome.hintPenalty,
    });
  } catch (err) {
    console.error('API Hint Error:', err);
    return c.json(error('Hint failed'), 400);
  }
});

api.get('/community', async (c) => {
  try {
    const day = postDay();
    const community = await buildCommunity(day, getDayTrack(day));
    return c.json<CommunityResponse>({ type: 'community', community });
  } catch (err) {
    console.error('API Community Error:', err);
    return c.json(error('Community failed'), 400);
  }
});

type ReplayBody = {
  code?: unknown;
};

api.post('/share-comment', async (c) => {
  // Sharing posts as the player, so a real logged-in account is required
  // (a logged-out LOID identity cannot comment). No body is accepted: the
  // comment text is built server-side from the stored result.
  const userId = context.userId;
  if (!userId) return c.json(error('Log in to Reddit to post your replay code'), 401);

  try {
    const outcome = await shareResultAsComment(postDay(), userId);
    if (outcome.kind === 'no-result') {
      return c.json(error('Topple today’s bell first, then share your code'), 400);
    }
    if (outcome.kind === 'failed') {
      return c.json(error('Could not post the comment — copy your code instead'), 502);
    }
    return c.json<ShareCommentResponse>({
      type: 'share-comment',
      alreadyShared: outcome.kind === 'duplicate',
      ...(outcome.kind === 'posted' ? { commentId: outcome.commentId } : {}),
    });
  } catch (err) {
    console.error('API Share Comment Error:', err);
    return c.json(error('Could not post the comment — copy your code instead'), 502);
  }
});

api.post('/replay', async (c) => {
  const body = await c.req.json<ReplayBody>().catch((): ReplayBody => ({}));
  if (typeof body.code !== 'string') return c.json(error('code is required'), 400);
  const placements = decodeReplayCode(body.code);
  if (!placements) return c.json(error('That replay code is not valid'), 400);
  const track = getDayTrack(postDay());
  const invalid = validatePlacements(track, placements);
  if (invalid) return c.json(error('That replay code does not fit today’s track'), 400);
  return c.json<ReplayResponse>({
    type: 'replay',
    placements,
    previewScore: scorePlacements(track, placements),
  });
});
