import { eq } from 'drizzle-orm';
import { config } from '../config.ts';
import { db, schema } from '../db/index.ts';
import { vaultReady, unseal } from '../vault/crypto.ts';

/**
 * The last check on anything that leaves the laptop: mail, invitations,
 * text typed into a site. It looks for things that must never leave, whoever
 * asked: saved passwords, API keys, private keys, card numbers. Code decides,
 * so a page or mail that talks the model round still cannot get them out.
 */

const patterns: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'приватный ключ'],
  [/\b(?:sk|rk)-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/, 'ключ API'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'ключ AWS'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'токен GitHub'],
  [/\bxox[abpr]-[A-Za-z0-9-]{10,}/, 'токен Slack'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'ключ Google'],
];

/** Card numbers: 13 to 19 digits, spaces or dashes allowed, passing the Luhn check. */
function hasCardNumber(text: string): boolean {
  for (const match of text.matchAll(/\b\d(?:[ -]?\d){12,18}\b/g)) {
    const digits = match[0].replace(/\D/g, '');
    if (digits.length < 13 || /^(\d)\1+$/.test(digits)) continue;
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

function vaultSecrets(userId: number): string[] {
  if (!vaultReady()) return [];
  const rows = db().select().from(schema.logins).where(eq(schema.logins.userId, userId)).all();
  const secrets: string[] = [];
  for (const row of rows) {
    for (const sealed of [row.password, row.totp]) {
      if (!sealed) continue;
      try {
        secrets.push(unseal(sealed));
      } catch {
        // A login sealed with an old key cannot leak through us either.
      }
    }
  }
  return secrets;
}

function serverSecrets(): string[] {
  return [
    config.OPENAI_API_KEY,
    config.ANTHROPIC_API_KEY,
    config.DEEPSEEK_API_KEY,
    config.AI_API_KEY,
    config.GOOGLE_CLIENT_SECRET,
    config.HAMDAM_VAULT_KEY,
  ].filter((s): s is string => !!s);
}

/** What kinds of secret the text holds; empty when it may go. */
export function findSecrets(userId: number, text: string): string[] {
  if (!text) return [];
  const found = new Set<string>();
  const squeezed = text.replace(/\s+/g, '');
  for (const secret of vaultSecrets(userId)) {
    if (secret.length >= 6 && (text.includes(secret) || squeezed.includes(secret))) found.add('пароль или код из хранилища');
  }
  for (const secret of serverSecrets()) {
    if (secret.length >= 8 && (text.includes(secret) || squeezed.includes(secret))) found.add('ключ из настроек сервера');
  }
  for (const [pattern, label] of patterns) if (pattern.test(text)) found.add(label);
  if (hasCardNumber(text)) found.add('номер карты');
  return [...found];
}

export function leakRefusal(found: string[]): string {
  return `Не отправлено: в тексте ${found.join(', ')}. Такое не уходит наружу ни при каких условиях. Убери это из текста; если владельцу нужно передать это кому-то, он сделает это сам.`;
}
