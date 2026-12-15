import type { User } from '../db/schema.ts';
import { googleConnection, hasCalendar, hasDrive } from '../google/oauth.ts';
import { userPlugins } from './store.ts';

export function googleState(user: Pick<User, 'id'>, scope: 'gmail' | 'calendar' | 'drive'): boolean {
  const connection = googleConnection(user.id);
  if (!connection) return false;
  return scope === 'gmail' ? true : scope === 'calendar' ? hasCalendar(connection) : hasDrive(connection);
}

/** Google parts he has plus his switched-on MCP servers, for the settings row. */
export function connectedPluginCount(user: Pick<User, 'id'>): number {
  const google = (['gmail', 'calendar', 'drive'] as const).filter((s) => googleState(user, s)).length;
  return google + userPlugins(user.id).filter((p) => p.enabled).length;
}
