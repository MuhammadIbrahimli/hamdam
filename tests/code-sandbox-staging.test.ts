import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { CodeWorkspace } from '../src/code/workspace.ts';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');

async function fixture(test: (p: { base:string; project:string; stage:string; workspace:CodeWorkspace;
  policy: {privateParent:string; verifyWindowsPrivateAcl: () => boolean} }) => Promise<void>) {
  const parent = await realpath(process.platform === 'win32' ? homedir() : tmpdir());
  const base = await realpath(await mkdtemp(join(parent,'hamdam stage ')));
  const project=join(base,'project'), stage=join(base,'private stage');
  await mkdir(project, { mode:0o700 });
  await mkdir(stage, { mode:0o700 });
  // Test fixture only; no product Windows ACL verifier is supplied by this PR.
  const policy = { privateParent:stage, verifyWindowsPrivateAcl:()=>true };
  try { await test({base,project,stage,workspace:await CodeWorkspace.open('owner',project),policy}); }
  finally { await rm(base,{recursive:true,force:true}); }
}
it('stages only explicitly approved bytes and cleans only its generated child', () => fixture(async f=>{
  const bytes='one\r\ntwo\r\n';
  await mkdir(join(f.project,'src folder'));
  await writeFile(join(f.project,'src folder','a.ts'),bytes);
  await writeFile(join(f.project,'.env'),'demo-not-for-staging');
  await writeFile(join(f.project,'other.txt'),'not chosen');
  const made=await f.workspace.stageSandboxInput('owner',f.policy,[{path:'src folder/a.ts',sha256:hash(bytes)}]);
  expect(await readFile(join(made.directory,'src folder','a.ts'),'utf8')).toBe(bytes);
  expect(await readdir(made.directory)).toEqual(['src folder']);
  expect(made.files[0]).toMatchObject({relativePath:'src folder/a.ts',sha256:hash(bytes)});
  await made.cleanup();
  expect(await readdir(f.stage)).toEqual([]);
  expect(await readFile(join(f.project,'other.txt'),'utf8')).toBe('not chosen');
}));
it('does not create a stage on changed bytes, secret material, traversal, alternate owner or reused file path', () => fixture(async f=>{
  const bytes='const nice=1;'; await writeFile(join(f.project,'chosen.ts'),bytes);
  await writeFile(join(f.project,'config.json'),'{"token": "1234","client_secret":"demo-credential"}');
  const valid={path:'chosen.ts',sha256:hash(bytes)};
  for(const [owner, paths] of [
    ['other',[valid]], ['owner',[{...valid,sha256:hash('stale')}]],
    ['owner',[valid,{path:'../chosen.ts',sha256:hash(bytes)}]],
    ['owner',[valid,valid]], ['owner',[{path:'config.json',sha256:hash('{"token": "1234","client_secret":"demo-credential"}')}]],
  ] as const) await expect(f.workspace.stageSandboxInput(owner,f.policy,paths)).rejects.toThrow();
  expect(await readdir(f.stage)).toEqual([]);
}));
it('fails closed on a linked staging parent, staging inside a project, or rejected Windows ACL', () => fixture(async f=>{
  const bytes='safe'; await writeFile(join(f.project,'input.txt'),bytes);
  const alias=join(f.base,'alias'); await symlink(f.stage,alias,process.platform==='win32'?'junction':'dir');
  const list=[{path:'input.txt',sha256:hash(bytes)}];
  await expect(f.workspace.stageSandboxInput('owner',{...f.policy,privateParent:alias},list)).rejects.toThrow();
  await expect(f.workspace.stageSandboxInput('owner',{...f.policy,privateParent:f.project},list)).rejects.toThrow();
  if(process.platform==='win32'){
    await expect(f.workspace.stageSandboxInput('owner',{privateParent:f.stage},list)).rejects.toThrow();
    await expect(f.workspace.stageSandboxInput('owner',{...f.policy,verifyWindowsPrivateAcl:()=>false},list)).rejects.toThrow();
  }
  expect(await readdir(f.stage)).toEqual([]);
}));
