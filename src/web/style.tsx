import type { Hono } from 'hono';
import { learnStyle, saveStyle } from '../style.ts';
import { registerModule, type Env } from './app.tsx';

function styleModule(app: Hono<Env>): void {
  app.post('/style', async (c) => {
    const form = await c.req.parseBody();
    saveStyle(c.get('user').id, String(form.style ?? ''));
    return c.redirect('/settings?saved=1');
  });

  app.post('/style/delete', (c) => {
    saveStyle(c.get('user').id, null);
    return c.redirect('/settings?saved=1');
  });

  app.post('/style/learn', async (c) => {
    const result = await learnStyle(c.get('user')).catch((error) => ({
      ok: false as const,
      reason: `Не получилось: ${error instanceof Error ? error.message : 'ошибка'}`,
    }));
    return result.ok ? c.redirect('/settings?saved=1') : c.text(result.reason, 400);
  });
}

registerModule(styleModule);
