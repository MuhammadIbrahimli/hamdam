import type { Plugin } from '../db/schema.ts';

export const GITHUB_MCP = 'https://api.githubcopilot.com/mcp/';
export const GITHUB_REPOSITORY_PRESET = 'github-repository-read';

const repositoryReadTools = ['get_file_contents', 'list_branches', 'list_commits', 'get_commit', 'list_tags'] as const;

/** The flag may only be set via the explicit owner-selected catalog entry. */
export function githubRepositoryReads(plugin: Pick<Plugin, 'url' | 'githubRepositoryReads'>): boolean {
  return plugin.githubRepositoryReads === true && plugin.url === GITHUB_MCP;
}

export function githubMcpRestrictions(plugin: Pick<Plugin, 'url' | 'githubRepositoryReads'>): Record<string, string> {
  return githubRepositoryReads(plugin)
    ? { 'X-MCP-Readonly': 'true', 'X-MCP-Tools': repositoryReadTools.join(',') }
    : {};
}

/** A remote hint may narrow the application's own allowlist, never expand it. */
export function isAllowedRepositoryRead(name: string, advertisedReadOnly: boolean): boolean {
  return advertisedReadOnly && repositoryReadTools.some((tool) => tool === name);
}
