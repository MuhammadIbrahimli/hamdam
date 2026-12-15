import { and, eq } from 'drizzle-orm';
import { config } from '../config.ts';
import { db, schema } from '../db/index.ts';
import type { Connection } from '../db/schema.ts';
import { http } from '../http.ts';
import { seal, unseal } from '../vault/crypto.ts';

/** Read, draft and send mail; nothing else in the account. */
export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.send',
];

/** See calendars and busy times, and add or change events. Optional: the owner may untick it. */
export const CALENDAR_SCOPES = ['https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/calendar.events'];

export const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.readonly'];

/** Drive is optional too: read-only, to find and read the owner's files. */
export function hasDrive(connection: Connection | undefined): boolean {
  const granted = connection?.scopes.split(' ') ?? [];
  return DRIVE_SCOPES.every((s) => granted.includes(s));
}

export function hasCalendar(connection: Connection | undefined): boolean {
  const granted = connection?.scopes.split(' ') ?? [];
  return CALENDAR_SCOPES.every((s) => granted.includes(s));
}

export function googleReady(): boolean {
  return !!config.GOOGLE_CLIENT_ID && !!config.GOOGLE_CLIENT_SECRET;
}

export function redirectUri(): string {
  return new URL('/connect/google/callback', config.APP_URL).toString();
}

export function authorizeUrl(state: string): string {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: config.GOOGLE_CLIENT_ID ?? '',
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: [...GMAIL_SCOPES, ...CALENDAR_SCOPES, ...DRIVE_SCOPES].join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  }).toString();
  return url.toString();
}

async function tokenRequest(body: Record<string, string>) {
  const response = await http('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.GOOGLE_CLIENT_ID ?? '', client_secret: config.GOOGLE_CLIENT_SECRET ?? '', ...body }),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, any>;
  if (!response.ok) throw new Error(`Google: ${data.error_description ?? data.error ?? response.status}`);
  return data;
}

const accessTokens = new Map<number, { token: string; expires: number }>();

/** Finishes the sign-in: swaps the code for tokens and saves the sealed refresh token. */
export async function finishConnect(userId: number, code: string): Promise<Connection> {
  const data = await tokenRequest({ code, grant_type: 'authorization_code', redirect_uri: redirectUri() });
  if (!data.refresh_token) throw new Error('Google не выдал постоянный доступ. Отключи Hamdam в настройках Google-аккаунта и подключи снова.');
  const granted = String(data.scope ?? '');
  const missing = GMAIL_SCOPES.filter((s) => !granted.split(' ').includes(s));
  if (missing.length) throw new Error('Нужны все галочки доступа к почте: чтение, черновики и отправка.');
  accessTokens.set(userId, { token: data.access_token, expires: Date.now() + (data.expires_in ?? 3600) * 1000 });
  const profile = await gmailProfile(userId);
  return db()
    .insert(schema.connections)
    .values({ userId, provider: 'google', account: profile, refreshToken: seal(data.refresh_token), scopes: granted })
    .onConflictDoUpdate({
      target: [schema.connections.userId, schema.connections.provider],
      set: { account: profile, refreshToken: seal(data.refresh_token), scopes: granted },
    })
    .returning()
    .get();
}

async function gmailProfile(userId: number): Promise<string> {
  const token = accessTokens.get(userId)!.token;
  const response = await http('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: { authorization: `Bearer ${token}` } });
  const data = (await response.json()) as { emailAddress?: string };
  if (!response.ok || !data.emailAddress) throw new Error('Не удалось прочитать адрес почты.');
  return data.emailAddress;
}

export function googleConnection(userId: number): Connection | undefined {
  return db()
    .select()
    .from(schema.connections)
    .where(and(eq(schema.connections.userId, userId), eq(schema.connections.provider, 'google')))
    .get();
}

/** A fresh access token, refreshed a minute before it runs out. */
export async function accessToken(userId: number): Promise<string> {
  const cached = accessTokens.get(userId);
  if (cached && cached.expires - 60_000 > Date.now()) return cached.token;
  const connection = googleConnection(userId);
  if (!connection) throw new Error('Gmail не подключён.');
  const data = await tokenRequest({ refresh_token: unseal(connection.refreshToken), grant_type: 'refresh_token' });
  accessTokens.set(userId, { token: data.access_token, expires: Date.now() + (data.expires_in ?? 3600) * 1000 });
  return data.access_token;
}

/** Revokes the access at Google and forgets the tokens. */
export async function disconnectGoogle(userId: number): Promise<void> {
  const connection = googleConnection(userId);
  if (!connection) return;
  await http(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(unseal(connection.refreshToken))}`, { method: 'POST' }).catch(() => {});
  db().delete(schema.connections).where(eq(schema.connections.id, connection.id)).run();
  accessTokens.delete(userId);
}

export function forgetAccessTokens(): void {
  accessTokens.clear();
}
