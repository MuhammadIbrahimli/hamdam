import { expect, it } from 'vitest';
import { db, openDb, useDb } from '../src/db/index.ts';
import { client } from './helpers.ts';

it('serves a no-store readiness result without signing in or invoking providers', async () => {
  const app = client();
  const res = await app.get('/healthz');
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('set-cookie')).toBeNull();
  expect(await res.json()).toEqual({ ok: true });
  expect((await app.get('/')).status).toBe(302);
});

it('returns an opaque unavailable result if the SQLite connection fails', async () => {
  const prior = db();
  const closed = openDb(':memory:');
  (closed as typeof closed & { $client: { close(): void } }).$client.close();
  useDb(closed);
  try {
    const res = await client().get('/healthz');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false });
    expect(res.headers.get('cache-control')).toBe('no-store');
  } finally {
    useDb(prior);
  }
});
