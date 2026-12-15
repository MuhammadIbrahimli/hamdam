import { http } from '../http.ts';
import { accessToken } from './oauth.ts';

const API = 'https://www.googleapis.com/drive/v3';
const MAX_TEXT = 30_000;

async function call(userId: number, path: string): Promise<Response> {
  const response = await http(`${API}${path}`, { headers: { authorization: `Bearer ${await accessToken(userId)}` } });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as any;
    throw new Error(`Drive: ${data?.error?.message ?? response.status}`);
  }
  return response;
}

export type DriveFile = { id: string; name: string; mimeType: string; modified: string; owner: string; link: string };

type GFile = { id: string; name: string; mimeType: string; modifiedTime?: string; webViewLink?: string; owners?: { emailAddress?: string }[] };

const toFile = (f: GFile): DriveFile => ({
  id: f.id,
  name: f.name,
  mimeType: f.mimeType,
  modified: f.modifiedTime ?? '',
  owner: f.owners?.[0]?.emailAddress ?? '',
  link: f.webViewLink ?? '',
});

const quote = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** Files whose name or text has these words; the newest first when there are no words. */
export async function searchFiles(userId: number, words?: string): Promise<DriveFile[]> {
  const q = [words?.trim() ? `fullText contains ${quote(words.trim())}` : '', 'trashed = false'].filter(Boolean).join(' and ');
  const params = new URLSearchParams({
    q,
    pageSize: '15',
    fields: 'files(id,name,mimeType,modifiedTime,webViewLink,owners(emailAddress))',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });
  if (!words?.trim()) params.set('orderBy', 'modifiedTime desc');
  const data = (await (await call(userId, `/files?${params}`)).json()) as { files?: GFile[] };
  return (data.files ?? []).map(toFile);
}

/** Google's own formats are exported as text; plain files are read as they are. */
const exports: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
  'application/vnd.google-apps.presentation': 'text/plain',
};

const readable = (mime: string) => mime.startsWith('text/') || ['application/json', 'application/xml', 'application/javascript'].includes(mime);

export async function readFile(userId: number, fileId: string): Promise<{ file: DriveFile; text: string; cut: boolean } | { file: DriveFile; unsupported: true }> {
  const id = encodeURIComponent(fileId);
  const meta = (await (await call(userId, `/files/${id}?fields=id,name,mimeType,modifiedTime,webViewLink,owners(emailAddress)&supportsAllDrives=true`)).json()) as GFile;
  const file = toFile(meta);
  const exportAs = exports[meta.mimeType];
  let response: Response;
  if (exportAs) response = await call(userId, `/files/${id}/export?mimeType=${encodeURIComponent(exportAs)}`);
  else if (readable(meta.mimeType)) response = await call(userId, `/files/${id}?alt=media&supportsAllDrives=true`);
  else return { file, unsupported: true };
  const text = await response.text();
  return { file, text: text.slice(0, MAX_TEXT), cut: text.length > MAX_TEXT };
}
