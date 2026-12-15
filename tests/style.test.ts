import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.ts';
import { db, schema } from '../src/db/index.ts';
import { GMAIL_SCOPES } from '../src/google/oauth.ts';
import { useHttp } from '../src/http.ts';
import { learnStyle, ownWords } from '../src/style.ts';
import { newVaultKey, seal } from '../src/vault/crypto.ts';
import { client, events, makeUser, scriptModel } from './helpers.ts';

beforeEach(() => {
  config.HAMDAM_VAULT_KEY = newVaultKey();
});
afterEach(() => {
  config.HAMDAM_VAULT_KEY = undefined;
});

const bodies = [
  'Салам, Али!\nДавай завтра в 10.\nМ.\n\nOn Mon, Dec 14, Ali wrote:\n> Когда удобно?',
  'Привет\nСкинул файл, глянь.\nМ.',
  'Hi Sam,\nThanks, works for me.\nMuhammad\n> quoted',
];

function fakeSent() {
  const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
  const queries: string[] = [];
  useHttp(async (input) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) return json({ access_token: 'at', expires_in: 3600 });
    if (url.includes('/messages?')) {
      queries.push(new URL(url).searchParams.get('q')!);
      return json({ messages: bodies.map((_, i) => ({ id: `s${i}` })) });
    }
    const id = /messages\/(s\d)/.exec(url)?.[1];
    const i = Number(id?.slice(1));
    return json({ id, threadId: id, payload: { headers: [], mimeType: 'text/plain', body: { data: Buffer.from(bodies[i]).toString('base64url') } } });
  });
  return queries;
}

describe('writing style', () => {
  it('keeps only his own words from a reply', () => {
    expect(ownWords(bodies[0])).toBe('Салам, Али!\nДавай завтра в 10.\nМ.');
    expect(ownWords(bodies[2])).toBe('Hi Sam,\nThanks, works for me.\nMuhammad');
  });

  it('learns the style from sent mail, saves it, and uses it for drafts', async () => {
    const user = await makeUser();
    db().insert(schema.connections).values({ userId: user.id, provider: 'google', account: 'm@gmail.com', refreshToken: seal('rt'), scopes: GMAIL_SCOPES.join(' ') }).run();
    const queries = fakeSent();
    const script = scriptModel([{ text: '- Пишет коротко, на «ты»\n- Подпись «М.»' }]);
    const result = await learnStyle(user);
    expect(result).toEqual({ ok: true, style: '- Пишет коротко, на «ты»\n- Подпись «М.»' });
    expect(queries[0]).toContain('in:sent');
    const sentToModel = JSON.stringify(script.prompts[0]);
    expect(sentToModel).toContain('Давай завтра в 10.');
    expect(sentToModel).not.toContain('Когда удобно');

    const fresh = db().select().from(schema.users).where(eq(schema.users.id, user.id)).get()!;
    const chat = scriptModel([{ text: 'Ок' }]);
    await events(await client(fresh).postJson('/chat', { text: 'Напиши Али' }));
    expect(JSON.stringify(chat.prompts[0])).toContain('Подпись «М.»');
    expect(await (await client(fresh).get('/settings')).text()).toContain('Подпись «М.»');
  });

  it('needs Gmail to learn, and lets him write or delete it himself', async () => {
    const user = await makeUser();
    expect(await learnStyle(user)).toMatchObject({ ok: false });
    const app = client(user);
    await app.postForm('/style', { style: 'Коротко, без приветствия' });
    const style = () => db().select().from(schema.users).where(eq(schema.users.id, user.id)).get()!.writingStyle;
    expect(style()).toBe('Коротко, без приветствия');
    await app.postForm('/style/delete', {});
    expect(style()).toBeNull();
  });
});
