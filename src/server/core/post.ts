import { reddit } from '@devvit/web/server';
import { getDayTrack } from '../../shared/solve';
import { hasPostForDay, markPostCreated, setPinnedComment, todayUtc } from './game';

/**
 * The pinned comment that gathers today's chains. Reddit's DevRel team
 * recommends this shape for daily games: the app creates one pinned
 * comment and player scores/replay codes land as replies to it, instead
 * of top-level comments (which would block later app publishing).
 */
const pinnedCommentText = (trackName: string): string =>
  [
    `🔔 **Today's chains — ${trackName}**`,
    '',
    'Post your replay code here: finish your run in the game above, tap **"Post my code"**, and your chain lands as a reply to this comment under your own name. Tap anyone\'s code to watch their exact chain — or remix it and beat them.',
    '',
    '**How to play (60 seconds):** tap a platform to place a domino (you have **5**), tap a placed domino to flip its fall direction, aim one at the ball to cross a wide gap, then press **Topple!** and ring the golden bell.',
    '',
    '**Scoring (server-verified, 0–1000):** Reach 400 · Bell 300 · Chain 200 · Efficiency 100. Three topples a day — topples two and three cost 60/120 points, hints cost 75, so a clean first chain still wins. Lock your best chain to reveal today\'s leaderboard, best-chain ghost, and heatmap; practice after that is unlimited.',
    '',
    'New track tomorrow at 00:05 UTC. How close did your chain get today? 🔔',
  ].join('\n');

/** Creates today's Bellfall post (idempotent per UTC day). */
export const createPost = async (day: string = todayUtc()) => {
  const track = getDayTrack(day);
  const post = await reddit.submitCustomPost({
    title: `Bellfall — ${track.name} · ${day}`,
    postData: { day },
  });
  await markPostCreated(day, post.id);
  // Best-effort: the pinned chains comment must never fail post creation.
  // If pinning is refused, the comment still gathers replies and a
  // moderator can sticky it by hand; if the comment itself fails, shares
  // fall back to top-level comments (see shareResultAsComment).
  try {
    const pinned = await reddit.submitComment({
      id: post.id,
      text: pinnedCommentText(track.name),
      runAs: 'APP',
    });
    await setPinnedComment(day, pinned.id);
    try {
      await pinned.distinguish(true);
    } catch (error) {
      console.error('Could not sticky the pinned chains comment (pin it manually):', error);
    }
  } catch (error) {
    console.error('Could not create the pinned chains comment:', error);
  }
  return post;
};

export const createDailyPostIfMissing = async (): Promise<void> => {
  const day = todayUtc();
  if (await hasPostForDay(day)) return;
  await createPost(day);
};
