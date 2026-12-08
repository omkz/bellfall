import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import { context } from '@devvit/web/server';
import { createPost } from '../core/post';
import { getPostIdForDay, todayUtc } from '../core/game';

export const menu = new Hono();

menu.post('/post-create', async (c) => {
  try {
    // Idempotent: if today's post already exists, open it instead of posting a duplicate.
    // Stored post ids are T3 thing ids (t3_…); comment URLs take the bare id.
    const bareId = (id: string): string => id.replace(/^t3_/, '');
    const existingId = await getPostIdForDay(todayUtc());
    if (existingId) {
      return c.json<UiResponse>(
        {
          navigateTo: `https://reddit.com/r/${context.subredditName}/comments/${bareId(existingId)}`,
        },
        200
      );
    }
    const post = await createPost();
    return c.json<UiResponse>(
      {
        navigateTo: `https://reddit.com/r/${context.subredditName}/comments/${bareId(post.id)}`,
      },
      200
    );
  } catch (error) {
    console.error(`Error creating post: ${error}`);
    return c.json<UiResponse>({ showToast: 'Failed to create post' }, 400);
  }
});
