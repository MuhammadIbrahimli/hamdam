import { and, eq } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import type { Site, SiteRights } from '../db/schema.ts';
import { seal, unseal } from './crypto.ts';

/** "https://www.Example.com/login" → "example.com". Returns null for anything that isn't a host. */
export function normalizeDomain(input: string): string | null {
  let host = input.trim().toLowerCase();
  try {
    host = new URL(host.includes('://') ? host : `https://${host}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

/** A host belongs to a domain when it is the domain or one of its subdomains. */
export function hostMatches(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return h === domain || h.endsWith(`.${domain}`);
}

export function userSites(userId: number): Site[] {
  return db().select().from(schema.sites).where(eq(schema.sites.userId, userId)).orderBy(schema.sites.domain).all();
}

/** The most specific site the owner set up for this host, if any. */
export function siteForHost(userId: number, host: string): Site | undefined {
  return userSites(userId)
    .filter((s) => hostMatches(host, s.domain))
    .sort((a, b) => b.domain.length - a.domain.length)[0];
}

export function rightsForHost(userId: number, host: string): SiteRights {
  return siteForHost(userId, host)?.rights ?? 'read';
}

export function saveSite(userId: number, domain: string, rights: SiteRights): Site {
  return db()
    .insert(schema.sites)
    .values({ userId, domain, rights })
    .onConflictDoUpdate({ target: [schema.sites.userId, schema.sites.domain], set: { rights } })
    .returning()
    .get();
}

export function deleteSite(userId: number, id: number): void {
  db().delete(schema.sites).where(and(eq(schema.sites.id, id), eq(schema.sites.userId, userId))).run();
}

export type LoginInput = { domain: string; label?: string; username: string; password: string; totp?: string };

/** Saves a login; a site with a login gets the right to act unless the owner set otherwise. */
export function saveLogin(userId: number, input: LoginInput) {
  const existing = db()
    .select()
    .from(schema.sites)
    .where(and(eq(schema.sites.userId, userId), eq(schema.sites.domain, input.domain)))
    .get();
  const site = existing ?? saveSite(userId, input.domain, 'act');
  return db()
    .insert(schema.logins)
    .values({
      userId,
      siteId: site.id,
      label: input.label?.trim() || input.domain,
      username: seal(input.username),
      password: seal(input.password),
      totp: input.totp ? seal(input.totp) : null,
    })
    .returning({ id: schema.logins.id })
    .get();
}

export function deleteLogin(userId: number, id: number): void {
  db().delete(schema.logins).where(and(eq(schema.logins.id, id), eq(schema.logins.userId, userId))).run();
}

/** What the model and the pages may see: never a secret. */
export type LoginSummary = { id: number; label: string; domain: string; rights: SiteRights; hasTwoFactor: boolean; lastUsedAt: Date | null };

export function loginSummaries(userId: number): LoginSummary[] {
  return db()
    .select({
      id: schema.logins.id,
      label: schema.logins.label,
      domain: schema.sites.domain,
      rights: schema.sites.rights,
      totp: schema.logins.totp,
      lastUsedAt: schema.logins.lastUsedAt,
    })
    .from(schema.logins)
    .innerJoin(schema.sites, eq(schema.logins.siteId, schema.sites.id))
    .where(eq(schema.logins.userId, userId))
    .all()
    .map(({ totp, ...rest }) => ({ ...rest, hasTwoFactor: !!totp }));
}

/** Finds a login by its label or site, for this owner only. */
export function findLogin(userId: number, name: string): LoginSummary | undefined {
  const wanted = name.trim().toLowerCase();
  const domain = normalizeDomain(name);
  const all = loginSummaries(userId);
  return all.find((l) => l.label.toLowerCase() === wanted) ?? all.find((l) => domain && l.domain === domain);
}

/** Opens a login's secrets. Only the browser's sign-in step calls this. */
export function openSecrets(userId: number, loginId: number) {
  const row = db()
    .select()
    .from(schema.logins)
    .where(and(eq(schema.logins.id, loginId), eq(schema.logins.userId, userId)))
    .get();
  if (!row) return undefined;
  db().update(schema.logins).set({ lastUsedAt: new Date() }).where(eq(schema.logins.id, row.id)).run();
  return { username: unseal(row.username), password: unseal(row.password), totp: row.totp ? unseal(row.totp) : undefined };
}
