import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { describe, expect, test } from 'vitest';
import { openCheckpointJournal } from '../src/code/checkpoint-journal.ts';

function fixture(run: (input: Parameters<typeof openCheckpointJournal>[0], base: string) => void) {
  // Hosted Windows TEMP can use an 8.3 alias. Test with the native canonical path, without relaxing production checks.
  const tempRoot = process.platform === 'win32' ? homedir() : tmpdir();
  const base = realpathSync.native(mkdtempSync(join(realpathSync.native(tempRoot), 'checkpoint-test-')));
  try {
    const root = join(base, 'project'), state = join(base, 'private');
    mkdirSync(root, {mode: 0o700}); mkdirSync(state, {mode: 0o700});
    // Fixture only. Production needs a real host ACL checker on Windows.
    run({owner:'owner', session:'session', canonicalWorkspaceRoot: root, hostStateDirectory: state,
      verifyWindowsPrivateAcl: () => true}, base);
  } finally { rmSync(base, {recursive:true,force:true}); }
}
describe('host checkpoint journal', () => {
  test('durable prepared/uncertain, applied, undone across reopen; no implicit replay', () => fixture(input => {
    const a = openCheckpointJournal(input);
    a.prepare('uncertain', {old:'bytes'});
    a.prepare('complete', { old:'bytes' });
    a.markApplied('complete', {old:'bytes',new:'new'});
    a.close();
    const b = openCheckpointJournal(input);
    expect(b.load().map(x => [x.id,x.status])).toEqual([['uncertain','prepared'],['complete','applied']]);
    expect(() => b.markUndone('uncertain')).toThrow();
    b.markUndone('complete'); b.close();
    const c = openCheckpointJournal(input);
    expect(c.load()[1]).toEqual({id:'complete',status:'undone',payload:{old:'bytes',new:'new'}});
    c.close();
  }));
  test('scope partitions owner, root and session', () => fixture((input, base) => {
    const a = openCheckpointJournal(input); a.prepare('keep', {}); a.close();
    const another = join(base,'other'); mkdirSync(another);
    for (const change of [{owner:'other'}, {session:'other'}, {canonicalWorkspaceRoot:another}]) {
      const x = openCheckpointJournal({...input,...change}); expect(x.load()).toEqual([]); x.close();
    }
  }));
  test('rejects oversize, invalid transitions and too many entries', () => fixture(input => {
    const a = openCheckpointJournal(input);
    expect(() => a.prepare('large', 'x'.repeat(512*1024))).toThrow();
    expect(() => a.markApplied('missing')).toThrow();
    for(let i=0;i<32;i++) a.prepare('row'+i, {});
    expect(() => a.prepare('tooMany', {})).toThrow();
    a.close();
  }));
  test('refuses overlap, filesystem root and symlink/junction state or worktrees', () => fixture((input, base) => {
    expect(() => openCheckpointJournal({...input,hostStateDirectory:input.canonicalWorkspaceRoot})).toThrow();
    const nested=join(input.canonicalWorkspaceRoot,'state'); mkdirSync(nested,{mode:0o700});
    expect(() => openCheckpointJournal({...input,hostStateDirectory:nested})).toThrow();
    expect(() => openCheckpointJournal({...input,hostStateDirectory:parse(base).root})).toThrow();
    const alias=join(base,'alias'); symlinkSync(input.hostStateDirectory,alias,process.platform==='win32'?'junction':'dir');
    expect(() => openCheckpointJournal({...input,hostStateDirectory:alias})).toThrow();
    expect(() => openCheckpointJournal({...input,canonicalWorkspaceRoot:alias})).toThrow();
    if (process.platform === 'win32') {
      expect(() => openCheckpointJournal({...input,verifyWindowsPrivateAcl:undefined})).toThrow();
    } else {
      chmodSync(input.hostStateDirectory, 0o755);
      expect(() => openCheckpointJournal(input)).toThrow();
    }
  }));
});
