import { config } from '../config.ts';
import { http } from '../http.ts';

/** One button under a message. */
export type Button = { text: string; callback_data: string };
export type Keyboard = Button[][];

export class TelegramError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

let tokenOverride: string | undefined;

/** Tests set a token without touching the environment. */
export function useTelegramToken(token: string | undefined): void {
  tokenOverride = token;
}

export function telegramToken(): string | undefined {
  return tokenOverride ?? config.TELEGRAM_BOT_TOKEN;
}

/** Calls one Bot API method. The token never appears in errors or logs. */
export async function tg<T = any>(method: string, params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
  const token = telegramToken();
  if (!token) throw new TelegramError('no-token');
  const response = await http(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
    signal,
  });
  const data = (await response.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string; error_code?: number };
  if (!data.ok) throw new TelegramError(data.description ?? `HTTP ${response.status}`, data.error_code ?? response.status);
  return data.result as T;
}

/** Downloads a file a person sent; bots can fetch files up to 20 MB. */
export async function downloadFile(fileId: string): Promise<{ data: Buffer; path: string }> {
  const file = await tg<{ file_path?: string }>('getFile', { file_id: fileId });
  if (!file.file_path) throw new TelegramError('file-too-big');
  const response = await http(`https://api.telegram.org/file/bot${telegramToken()}/${file.file_path}`);
  if (!response.ok) throw new TelegramError(`HTTP ${response.status}`, response.status);
  return { data: Buffer.from(await response.arrayBuffer()), path: file.file_path };
}
