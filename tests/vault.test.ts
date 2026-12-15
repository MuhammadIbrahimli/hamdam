import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.ts';
import { db, schema } from '../src/db/index.ts';
import { newVaultKey, seal, unseal } from '../src/vault/crypto.ts';
import { findLogin, hostMatches, normalizeDomain, openSecrets, rightsForHost, saveLogin } from '../src/vault/store.ts';
import { totp } from '../src/vault/totp.ts';
import { client, makeUser } from './helpers.ts';

beforeEach(() => {
  config.HAMDAM_VAULT_KEY = newVaultKey();
});
afterEach(() => {
  config.HAMDAM_VAULT_KEY = undefined;
});

describe('vault', () => {
  it('seals secrets so the database never holds them in the clear, and refuses tampering or another key', () => {
    const sealed = seal('hunter2-secret');
    expect(sealed).not.toContain('hunter2');
    expect(unseal(sealed)).toBe('hunter2-secret');
    const parts = sealed.split(':');
    parts[3] = Buffer.from('other').toString('base64');
    expect(() => unseal(parts.join(':'))).toThrow();
    config.HAMDAM_VAULT_KEY = newVaultKey();
    expect(() => unseal(sealed)).toThrow();
  });

  it('makes the same two-factor codes as authenticator apps', () => {
    // RFC 6238 test secret "12345678901234567890" in base32, at 59 seconds.
    expect(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59_000, 30, 8)).toBe('94287082');
  });

  it('reads domains and matches subdomains only', () => {
    expect(normalizeDomain('https://www.Whop.com/login')).toBe('whop.com');
    expect(normalizeDomain('not a site')).toBeNull();
    expect(hostMatches('auth.whop.com', 'whop.com')).toBe(true);
    expect(hostMatches('whop.com.evil.example', 'whop.com')).toBe(false);
    expect(hostMatches('notwhop.com', 'whop.com')).toBe(false);
  });

  it('saves a login from the page, shows no secret, and keeps owners apart', async () => {
    const owner = await makeUser();
    const other = await makeUser('other@example.com');
    const app = client(owner);
    const res = await app.postForm('/vault/logins', { domain: 'https://whop.com', label: 'Whop', username: 'me@example.com', password: 'Pa55-very-secret', totp: '' });
    expect(res.status).toBe(302);

    const page = await (await app.get('/vault')).text();
    expect(page).toContain('Whop');
    expect(page).not.toContain('Pa55-very-secret');
    expect(page).not.toContain('me@example.com');
    expect(JSON.stringify(db().select().from(schema.logins).all())).not.toContain('Pa55');
    expect(rightsForHost(owner.id, 'whop.com')).toBe('act');

    expect(findLogin(other.id, 'Whop')).toBeUndefined();
    expect(openSecrets(other.id, 1)).toBeUndefined();
    expect(openSecrets(owner.id, 1)?.password).toBe('Pa55-very-secret');
    expect(await (await client(other).get('/vault')).text()).not.toContain('<strong>Whop</strong>');
    await client(other).postForm('/vault/logins/1/delete', {});
    expect(db().select().from(schema.logins).all()).toHaveLength(1);
  });

  it('sets site rights and treats unknown sites as read only', async () => {
    const owner = await makeUser();
    expect(rightsForHost(owner.id, 'example.com')).toBe('read');
    await client(owner).postForm('/vault/sites', { domain: 'example.com', rights: 'act' });
    expect(rightsForHost(owner.id, 'shop.example.com')).toBe('act');
    await client(owner).postForm('/vault/sites/1', { rights: 'read' });
    expect(rightsForHost(owner.id, 'example.com')).toBe('read');
  });

  it('asks to switch the vault on when there is no key', async () => {
    config.HAMDAM_VAULT_KEY = undefined;
    const owner = await makeUser();
    expect(await (await client(owner).get('/vault')).text()).toContain('npm run vault:key');
    expect((await client(owner).postForm('/vault/logins', { domain: 'a.com', username: 'u', password: 'p' })).status).toBe(400);
    expect(saveLogin).toBeTypeOf('function');
  });
});
