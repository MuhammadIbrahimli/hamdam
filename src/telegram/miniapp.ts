import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Checks the data Telegram hands a Mini App, as Telegram documents it: the
 * hash is an HMAC-SHA256 of the sorted fields, keyed with HMAC("WebAppData",
 * bot token). Only Telegram knows the token, so valid data really came from
 * Telegram for this person. Old data is refused, so a copied link can't be
 * replayed for long.
 */
export function verifyInitData(initData: string, botToken: string, maxAgeSeconds = 24 * 3600, now = Date.now()): number | undefined {
  if (!initData || !botToken || initData.length > 8192) return undefined;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return undefined;
  params.delete('hash');
  const check = [...params.entries()]
    .map(([key, value]) => `${key}=${value}`)
    .sort()
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = createHmac('sha256', secret).update(check).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return undefined;

  const authDate = Number(params.get('auth_date'));
  if (!Number.isFinite(authDate) || now / 1000 - authDate > maxAgeSeconds || authDate - now / 1000 > 60) return undefined;
  try {
    const user = JSON.parse(params.get('user') ?? 'null') as { id?: number } | null;
    return typeof user?.id === 'number' ? user.id : undefined;
  } catch {
    return undefined;
  }
}

/** Builds signed init data, the way Telegram does; used by the tests. */
export function signInitData(fields: Record<string, string>, botToken: string): string {
  const check = Object.entries(fields)
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = createHmac('sha256', secret).update(check).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}
