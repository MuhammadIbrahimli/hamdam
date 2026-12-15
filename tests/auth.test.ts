import { describe, expect, it } from 'vitest';
import { client, makeUser } from './helpers.ts';

describe('sign-in', () => {
  it('sends a guest to the login page', async () => {
    const res = await client().get('/');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/login');
  });

  it('signs the owner in and sets a session cookie', async () => {
    await makeUser();
    const res = await client().postForm('/login', { email: 'owner@example.com', password: 'correct horse battery' });
    expect(res.status).toBe(302);
    expect(res.headers.get('set-cookie')).toMatch(/hamdam_session=.+HttpOnly/i);
  });

  it('locks the email after five wrong passwords', async () => {
    await makeUser();
    const app = client();
    for (let i = 0; i < 5; i++) await app.postForm('/login', { email: 'owner@example.com', password: 'wrong' });
    const res = await app.postForm('/login', { email: 'owner@example.com', password: 'correct horse battery' });
    expect(res.status).toBe(401);
    expect(await res.text()).toContain('Слишком много попыток');
  });

  it('refuses a cross-site form post', async () => {
    const user = await makeUser();
    const res = await client(user).request('/settings/approvals', {
      method: 'POST',
      body: new URLSearchParams({ auto: 'send_message' }),
      headers: { origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(res.status).toBe(403);
  });
});
