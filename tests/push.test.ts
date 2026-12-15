import { describe, expect, it } from 'vitest';
import { db, schema } from '../src/db/index.ts';
import { notify } from '../src/notify.ts';
import { pushKeys, resetPushKeys, usePushSender } from '../src/push.ts';
import { client, makeUser } from './helpers.ts';

const sub = (endpoint: string) => ({ endpoint, keys: { p256dh: 'BKey'.padEnd(87, 'x'), auth: 'authsecret12' } });

describe('phone notifications', () => {
  it('keeps one push key across restarts', async () => {
    const first = pushKeys().publicKey;
    resetPushKeys();
    expect(pushKeys().publicKey).toBe(first);
    const user = await makeUser();
    expect(await (await client(user).get('/connections')).text()).toContain(first);
  });

  it('subscribes a device, notifies only its owner, and forgets a gone device', async () => {
    const owner = await makeUser();
    const other = await makeUser('other@example.com');
    expect((await client(owner).postJson('/push/subscribe', sub('https://push.example/a'))).status).toBe(200);
    expect((await client(owner).postJson('/push/subscribe', sub('https://push.example/gone'))).status).toBe(200);
    expect((await client(other).postJson('/push/subscribe', sub('https://push.example/b'))).status).toBe(200);
    expect((await client(owner).postJson('/push/subscribe', sub('http://insecure.example/x'))).status).toBe(400);

    const delivered: { endpoint: string; payload: any }[] = [];
    usePushSender(async (subscription, payload) => {
      if (subscription.endpoint.endsWith('/gone')) throw Object.assign(new Error('gone'), { statusCode: 410 });
      delivered.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload) });
    });
    await notify(owner, { title: 'Задача', body: 'Готово', url: '/tasks/1' });
    expect(delivered).toEqual([{ endpoint: 'https://push.example/a', payload: { title: 'Задача', body: 'Готово', url: '/tasks/1' } }]);
    const left = db().select().from(schema.pushSubscriptions).all().map((s) => s.endpoint);
    expect(left.sort()).toEqual(['https://push.example/a', 'https://push.example/b']);

    // One owner cannot remove another owner's device.
    await client(other).postJson('/push/unsubscribe', { endpoint: 'https://push.example/a' });
    expect(db().select().from(schema.pushSubscriptions).all()).toHaveLength(2);
    await client(owner).postJson('/push/unsubscribe', { endpoint: 'https://push.example/a' });
    expect(db().select().from(schema.pushSubscriptions).all()).toHaveLength(1);
  });
});
