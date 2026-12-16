import { and, asc, eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import type { Plugin } from '../db/schema.ts';
import { GITHUB_MCP } from './permissions.ts';
import { seal, unseal } from '../vault/crypto.ts';

/** https anywhere, plain http only to this computer (a server he runs himself). */
export function pluginUrlProblem(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return 'Это не похоже на адрес. Нужен полный адрес сервера, например https://example.com/mcp.';
  }
  if (raw.length > 500) return 'Адрес слишком длинный.';
  if (url.username || url.password) return 'Пароль в адресе не нужен: впиши ключ в поле «Ключ доступа».';
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol === 'https:') return undefined;
  if (url.protocol === 'http:' && local) return undefined;
  return 'Адрес должен начинаться с https:// (http:// можно только для сервера на этом же компьютере).';
}

export function userPlugins(userId: number): Plugin[] {
  return db().select().from(schema.plugins).where(eq(schema.plugins.userId, userId)).orderBy(asc(schema.plugins.id)).all();
}

export function findPlugin(userId: number, id: number): Plugin | undefined {
  if (!Number.isInteger(id)) return undefined;
  return db()
    .select()
    .from(schema.plugins)
    .where(and(eq(schema.plugins.id, id), eq(schema.plugins.userId, userId)))
    .get();
}

/** A short ascii name for tool names, unique for this owner. */
function freeSlug(userId: number, wanted: string): string {
  const base = wanted.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 14) || 'plugin';
  const taken = new Set(userPlugins(userId).map((p) => p.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}${n}`)) return `${base}${n}`;
}

export function addPlugin(userId: number, input: { name: string; url: string; token?: string; slug?: string; githubRepositoryReads?: boolean }): Plugin {
  const problem = pluginUrlProblem(input.url);
  if (problem) throw new Error(problem);
  const token = input.token?.trim();
  return db()
    .insert(schema.plugins)
    .values({
      userId,
      slug: freeSlug(userId, input.slug ?? input.name),
      name: input.name.trim().slice(0, 60) || 'Плагин',
      url: input.url.trim(),
      token: token ? seal(token) : null,
      githubRepositoryReads: input.githubRepositoryReads === true && input.url.trim() === GITHUB_MCP,
    })
    .returning()
    .get();
}

export function removePlugin(plugin: Plugin): void {
  db().delete(schema.plugins).where(eq(schema.plugins.id, plugin.id)).run();
}

export function setPluginEnabled(plugin: Plugin, enabled: boolean): void {
  db().update(schema.plugins)
    .set({ enabled, lastError: null, bindingVersion: sql`${schema.plugins.bindingVersion} + 1` })
    .where(and(eq(schema.plugins.id, plugin.id), eq(schema.plugins.userId, plugin.userId), eq(schema.plugins.enabled, !enabled))).run();
}

export function recordPluginCheck(pluginId: number, result: { toolCount: number } | { error: string }): void {
  const set = 'error' in result ? { lastError: result.error.slice(0, 300) } : { toolCount: result.toolCount, lastError: null };
  db().update(schema.plugins).set(set).where(eq(schema.plugins.id, pluginId)).run();
}

export const pluginToken = (plugin: Plugin) => (plugin.token ? unseal(plugin.token) : undefined);
