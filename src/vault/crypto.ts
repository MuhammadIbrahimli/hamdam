import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from '../config.ts';

/** AES-256-GCM: a tampered or wrong-key secret fails to open instead of opening wrong. */
const VERSION = 'v1';

function key(): Buffer {
  const raw = config.HAMDAM_VAULT_KEY;
  if (!raw) throw new Error('HAMDAM_VAULT_KEY is not set.');
  const bytes = Buffer.from(raw, 'base64');
  if (bytes.length !== 32) throw new Error('HAMDAM_VAULT_KEY must be 32 bytes in base64 (npm run vault:key).');
  return bytes;
}

export function vaultReady(): boolean {
  try {
    key();
    return true;
  } catch {
    return false;
  }
}

export function newVaultKey(): string {
  return randomBytes(32).toString('base64');
}

export function seal(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [VERSION, iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

export function unseal(sealed: string): string {
  const [version, iv, tag, data] = sealed.split(':');
  if (version !== VERSION || !iv || !tag || data === undefined) throw new Error('Not a sealed vault value.');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}
