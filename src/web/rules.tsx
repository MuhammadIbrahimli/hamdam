import type { Hono } from 'hono';
import { acceptRule, addRule, deleteRule } from '../rules.ts';
import { registerModule, type Env } from './app.tsx';

const back = (value: unknown) => (value === '/settings' ? '/settings' : '/');

function rulesModule(app: Hono<Env>): void {
  app.post('/rules', async (c) => {
    const form = await c.req.parseBody();
    const text = String(form.text ?? '').trim();
    if (text.length < 3 || text.length > 300) return c.text('Правило: от 3 до 300 знаков.', 400);
    try {
      addRule(c.get('user').id, { text, noAskFor: String(form.noAskFor ?? '').trim() || null, status: 'active' });
    } catch (error) {
      return c.text(error instanceof Error ? error.message : 'Не получилось.', 400);
    }
    return c.redirect('/settings?saved=1');
  });

  app.post('/rules/:id/accept', (c) => {
    return acceptRule(c.get('user').id, Number(c.req.param('id'))) ? c.redirect('/') : c.notFound();
  });

  app.post('/rules/:id/delete', async (c) => {
    const form = await c.req.parseBody();
    deleteRule(c.get('user').id, Number(c.req.param('id')));
    return c.redirect(back(form.back));
  });
}

registerModule(rulesModule);
