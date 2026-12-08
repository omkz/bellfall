import { Hono } from 'hono';
import type { OnAppInstallRequest, TriggerResponse } from '@devvit/web/shared';
import { context } from '@devvit/web/server';
import { createPost } from '../core/post';
import { hasPostForDay, todayUtc } from '../core/game';

export const triggers = new Hono();

triggers.post('/on-app-install', async (c) => {
  try {
    const input = await c.req.json<OnAppInstallRequest>();
    // Idempotent: a reinstall/update must not duplicate today's post.
    if (await hasPostForDay(todayUtc())) {
      return c.json<TriggerResponse>(
        {
          status: 'success',
          message: `Today's Bellfall post already exists in r/${context.subredditName} (trigger: ${input.type})`,
        },
        200
      );
    }
    const post = await createPost();

    return c.json<TriggerResponse>(
      {
        status: 'success',
        message: `Post created in subreddit ${context.subredditName} with id ${post.id} (trigger: ${input.type})`,
      },
      200
    );
  } catch (error) {
    console.error(`Error creating post: ${error}`);
    return c.json<TriggerResponse>(
      {
        status: 'error',
        message: 'Failed to create post',
      },
      400
    );
  }
});
