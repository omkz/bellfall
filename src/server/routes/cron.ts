import { Hono } from 'hono';
import type { TaskResponse } from '@devvit/web/server';
import { createDailyPostIfMissing } from '../core/post';

export const cron = new Hono();

cron.post('/daily-post', async (c) => {
  try {
    await createDailyPostIfMissing();
    return c.json<TaskResponse>({}, 200);
  } catch (error) {
    console.error(`Error creating daily post: ${error}`);
    return c.json<TaskResponse>({}, 400);
  }
});
