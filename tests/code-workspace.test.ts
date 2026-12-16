import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodeWorkspace } from '../src/code/workspace.ts';

let base: string, root: string, outside: string;
const owner = 'owner', other = 'other-user';
beforeEach(async () => {
  base = await mkdtemp(join(process.platform === 'win32' ? homedir() : tmpdir(), 'hamdam Code mode '));
  root = join(base, 'approved folder');
  outside = join(base, 'approved folder extra');
  await mkdir(root);
  await mkdir(outside);
  await writeFile(join(root, 'test file.ts'), 'start\r\nend\r\n');
  await writeFile(join(outside, 'marker.ts'), 'outside');
});
afterEach(async () => { await rm(base, { recursive: true, force: true }); });

describe('local Code workspace', () => {
  it('denies absolute, traversal, UNC, drive, ADS, DOS names and secret paths before mutation', async () => {
    const host = await CodeWorkspace.open(owner, root, 'auto-edit');
    const paths = ['../approved folder extra/marker.ts', '..\\approved folder extra\\marker.ts',
      'nested/../target', join(outside, 'marker.ts'), '/etc/test', 'C:\\file',
      'C:file', '\\\\server\\share\\file', '\\\\?\\C:\\file', 'file:stream', 'file.',
      'CON.txt', 'COM1', '.env', 'foo/.ENV.production', '.git/config', 'windows/system32/a',
      '.ssh/config', 'Login Data', 'id_ed25519', 'a.pem', 'secrets/key.txt'];
    for (const path of paths) {
      await expect(host.propose(owner, { kind: 'write', path, content: 'no' })).rejects.toThrow();
    }
    expect(await readFile(join(outside, 'marker.ts'), 'utf8')).toBe('outside');
  });

  it('denies symlink/junction parents and hardlinks', async () => {
    const host = await CodeWorkspace.open(owner, root, 'auto-edit');
    await symlink(outside, join(root, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
    await link(join(outside, 'marker.ts'), join(root, 'hardlink.ts'));
    for (const path of ['redirect/marker.ts', 'hardlink.ts']) {
      await expect(host.propose(owner, { kind: 'write', path, content: 'no' })).rejects.toThrow();
      await expect(host.read(owner, path)).rejects.toThrow();
    }
    expect(await readFile(join(outside, 'marker.ts'), 'utf8')).toBe('outside');
  });

  it('asks by default, binds consent to the owner, and consumes consent once', async () => {
    const host = await CodeWorkspace.open(owner, root);
    const p = await host.propose(owner, { kind: 'edit', path: 'test file.ts', edits: [{ from: 'start', to: 'changed' }] });
    expect(p.requiresApproval).toBe(true);
    expect(p.before).toContain('start');
    await expect(host.apply(other, p.id, true)).rejects.toThrow();
    await expect(host.apply(owner, p.id)).rejects.toThrow();
    expect(await readFile(join(root, 'test file.ts'), 'utf8')).toBe('start\r\nend\r\n');
    const { checkpoint } = await host.apply(owner, p.id, true);
    expect(await readFile(join(root, 'test file.ts'), 'utf8')).toBe('changed\r\nend\r\n');
    await expect(host.apply(owner, p.id, true)).rejects.toThrow();
    await host.undo(owner, checkpoint, true);
    expect(await readFile(join(root, 'test file.ts'), 'utf8')).toBe('start\r\nend\r\n');
  });

  it('plan only cannot apply an edit, and changed input invalidates approval', async () => {
    const plan = await CodeWorkspace.open(owner, root, 'plan');
    const p = await plan.propose(owner, { kind: 'write', path: 'test file.ts', content: 'new' });
    await expect(plan.apply(owner, p.id, true)).rejects.toThrow();
    const host = await CodeWorkspace.open(owner, root);
    const q = await host.propose(owner, { kind: 'write', path: 'test file.ts', content: 'new' });
    await writeFile(join(root, 'test file.ts'), 'external edit');
    await expect(host.apply(owner, q.id, true)).rejects.toThrow();
    expect(await readFile(join(root, 'test file.ts'), 'utf8')).toBe('external edit');
  });

  it('dry-runs exact multi-edit, preserves CRLF and never undoes over later content', async () => {
    const host = await CodeWorkspace.open(owner, root, 'auto-edit');
    await expect(host.propose(owner, { kind: 'edit', path: 'test file.ts', edits: [
      { from: 'start', to: 'first' }, { from: 'absent', to: 'noop' }] })).rejects.toThrow();
    const p = await host.propose(owner, { kind: 'edit', path: 'test file.ts', edits: [
      { from: 'start\nend', to: 'first\nlast' }, { from: 'last', to: 'second' }] });
    const { checkpoint } = await host.apply(owner, p.id);
    expect(await readFile(join(root, 'test file.ts'), 'utf8')).toBe('first\r\nsecond\r\n');
    await writeFile(join(root, 'test file.ts'), 'manual');
    await expect(host.undo(owner, checkpoint, true)).rejects.toThrow();
    expect(await readFile(join(root, 'test file.ts'), 'utf8')).toBe('manual');
  });

  it('refuses secret-bearing files and output previews', async () => {
    const host = await CodeWorkspace.open(owner, root, 'auto-edit');
    await writeFile(join(root, 'accidental.txt'), '-----BEGIN PRIVATE KEY-----\nabc');
    await expect(host.read(owner, 'accidental.txt')).rejects.toThrow();
    await expect(host.propose(owner, { kind: 'write', path: 'a.ts', content: '-----BEGIN PRIVATE KEY-----\nabc' })).rejects.toThrow();
  });
});

describe('checkpoint safety', () => {
  it('won’t open a redirected root or approve a proposal after replacing its parent with a junction', async () => {
    const alias = join(base, 'redirected root');
    await symlink(outside, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(CodeWorkspace.open(owner, alias)).rejects.toThrow();
    await mkdir(join(root, 'nested'));
    const host = await CodeWorkspace.open(owner, root);
    const p = await host.propose(owner, { kind: 'write', path: 'nested/marker.ts', content: 'approved' });
    await rm(join(root, 'nested'), { recursive: true });
    await symlink(outside, join(root, 'nested'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(host.apply(owner, p.id, true)).rejects.toThrow();
    expect(await readFile(join(outside, 'marker.ts'), 'utf8')).toBe('outside');
  });

  it('binds two edits to one snapshot and consumes one approval at most once under concurrency', async () => {
    const host = await CodeWorkspace.open(owner, root);
    const first = await host.propose(owner, { kind: 'write', path: 'test file.ts', content: 'first' });
    const second = await host.propose(owner, { kind: 'write', path: 'test file.ts', content: 'second' });
    const runs = await Promise.allSettled([
      host.apply(owner, first.id, true), host.apply(owner, first.id, true), host.apply(owner, second.id, true),
    ]);
    expect(runs.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(await readFile(join(root, 'test file.ts'), 'utf8')).toBe('first');
  });

  it('can rewind sequential edits and remove a created file only after a separate approval', async () => {
    const host = await CodeWorkspace.open(owner, root, 'auto-edit');
    const filename = 'new file.ts';
    const create = await host.propose(owner, { kind: 'write', path: filename, content: 'first' });
    const one = await host.apply(owner, create.id);
    const replace = await host.propose(owner, { kind: 'write', path: filename, content: 'second' });
    const two = await host.apply(owner, replace.id);
    await host.undo(owner, two.checkpoint, true);
    expect(await host.read(owner, filename)).toBe('first');
    await expect(host.undo(owner, one.checkpoint)).rejects.toThrow();
    await host.undo(owner, one.checkpoint, true);
    await expect(readFile(join(root, filename))).rejects.toThrow();
  });
});

it('an explicitly configured private journal restores checkpoints after closing and reopening the host', async () => {
  const state = join(base, 'owner state');
  await mkdir(state, { mode: 0o700 });
  // On Windows the fixture supplies a controlled stub. A real verifier is required in production.
  const config = { hostStateDirectory: state, session: 'workspace-restart', verifyWindowsPrivateAcl: () => true };
  const first = await CodeWorkspace.open(owner, root, 'auto-edit', config);
  const p1 = await first.propose(owner, { kind: 'write', path: 'test file.ts', content: 'first' });
  const v1 = await first.apply(owner, p1.id);
  const p2 = await first.propose(owner, { kind: 'write', path: 'test file.ts', content: 'second' });
  const v2 = await first.apply(owner, p2.id);
  await first.close(owner);

  const next = await CodeWorkspace.open(owner, root, 'ask', config);
  expect(await next.read(owner, 'test file.ts')).toBe('second');
  await next.undo(owner, v2.checkpoint, true);
  await next.close(owner);

  const last = await CodeWorkspace.open(owner, root, 'ask', config);
  await last.undo(owner, v1.checkpoint, true);
  expect(await last.read(owner, 'test file.ts')).toBe('start\r\nend\r\n');
  await last.close(owner);
});

it('lists and searches only approved readable files, without following junctions or exposing secret text', async () => {
  await mkdir(join(root, 'src folder'));
  await writeFile(join(root, 'src folder', 'main.ts'), 'first line\r\nfeature: visible\r\n');
  await writeFile(join(root, 'src folder', '.env'), 'feature=private');
  await writeFile(join(root, 'suspicious.ts'), 'feature -----BEGIN PRIVATE KEY-----');
  await writeFile(join(outside, 'marker.ts'), 'feature: outside');
  await symlink(outside, join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  const host = await CodeWorkspace.open(owner, root);
  expect((await host.list(owner)).entries.some(e => e.path === 'alias')).toBe(false);
  expect((await host.glob(owner, 'm?in.ts')).files).toEqual(['src folder/main.ts']);
  expect((await host.search(owner, 'feature', '*.ts')).results).toEqual([
    {path: 'src folder/main.ts', line: 2, excerpt: 'feature: visible'},
  ]);
  await expect(host.search(other, 'feature')).rejects.toThrow();
  await expect(host.glob(owner, '*.ts', '../approved folder extra')).rejects.toThrow();
});
