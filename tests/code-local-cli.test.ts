import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('local console refuses outside writes, applies only confirmed edit, and separately confirms undo', async () => {
  const base = await mkdtemp(join(process.platform === 'win32' ? homedir() : tmpdir(), 'hamdam cli '));
  const root = join(base, 'demo folder');
  const file = join(root, 'main.txt'), outside = join(base, 'marker.txt');
  try {
    await mkdir(root);
    await writeFile(file, 'start\r\nend\r\n');
    await writeFile(outside, 'untouched');
    const run = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/codeLocal.ts', root], {
      input: [
        'write', '../marker.txt', 'break', 'edit', 'main.txt', 'start', 'no', 'нет',
        'edit', 'main.txt', 'start', 'yes', 'да',
        'list', 'find', 'yes', 'read', 'main.txt', 'undo', 'нет', 'read', 'main.txt', 'undo', 'да', 'read', 'main.txt', 'exit',
        '',
      ].join('\n'),
      encoding: 'utf8', timeout: 12_000,
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('Операция отклонена.');
    expect(run.stdout).toContain('Без изменений.');
    expect(run.stdout).toContain('Правка применена.');
    expect(run.stdout).toContain('yes\r\nend\r\n');
    expect(run.stdout).toContain('main.txt:1: yes');
    expect(run.stdout).toContain('Правка отменена.');
    expect(await readFile(file, 'utf8')).toBe('start\r\nend\r\n');
    expect(await readFile(outside, 'utf8')).toBe('untouched');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}, 15_000);
