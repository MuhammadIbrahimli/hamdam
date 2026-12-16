// Trusted local host only. The model is not given paths, approval tokens,
// ACL verifiers or access to this module. This code never runs a process.
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export type ApprovedStagingInput = { path: string; sha256: string };
export type HostStagingPolicy = {
  privateParent: string;
  verifyWindowsPrivateAcl?: (path: string) => boolean | Promise<boolean>;
};

const MAX_FILES = 32, MAX_TOTAL_BYTES = 512 * 1024;
const deny = (): never => { throw new Error('Подготовка копии Sandbox отклонена.'); };
const fold = (s: string) => process.platform === 'win32' ? s.toLowerCase() : s;
const samePath = (a: string, b: string) => fold(a) === fold(b);
const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');
function inside(root: string, path: string) {
  const r = relative(fold(root), fold(path));
  return !r || (!isAbsolute(r) && r !== '..' && !r.startsWith('..' + sep));
}

async function genuineDirectory(path: string) {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path)) deny();
  const selected = resolve(path);
  if (dirname(selected) === selected || !samePath(selected, await realpath(selected))) deny();
  let info = null;
  for (let item = selected; dirname(item) !== item; item = dirname(item)) {
    const st = await lstat(item, { bigint: true });
    if (st.isSymbolicLink() || !st.isDirectory()) deny();
    info ??= st;
  }
  return info ?? deny();
}
async function requirePrivate(path: string, policy: HostStagingPolicy) {
  const st = await genuineDirectory(path);
  if (process.platform === 'win32') {
    if (await policy.verifyWindowsPrivateAcl?.(path) !== true) deny();
  } else if (!process.getuid || st.uid !== BigInt(process.getuid()) || (st.mode & 0o077n)) deny();
  return st;
}
const sameStamp = (a: {dev: bigint; ino: bigint}, b: {dev: bigint; ino: bigint}) =>
  a.dev === b.dev && a.ino === b.ino;
function inputParts(path: string) {
  if (!path || path.length > 220 || /[\x00-\x1f\x7f%<>:"|?*~]/u.test(path)) deny();
  const p = path.split(/[\\/]/);
  if (p.length > 9 || p.some(part => !part || part.startsWith('.') || /[ .]$/.test(part) ||
    /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part) ||
    /credential|secret|password|token|browser.?profile|^node_modules$|^vendor$/i.test(part))) deny();
  if (!/\.(?:[cm]?[jt]sx?|py|php|rb|rs|go|java|cs|ps1|sh|html?|css|sql|md|txt|json|ya?ml|toml)$/i.test(p.at(-1)!)) deny();
  return p;
}
function knownSecret(text: string) {
  // Additional conservative staging checks; unknown secrets can look like
  // ordinary text. Require the owner to choose and inspect the listed files.
  return /(?:password|passwd|api[_ -]?key|client[_ -]?secret|access[_ -]?token|refresh[_ -]?token|private[_ -]?key)["']?\s*[:=]\s*["']?[^\s"'#,;}{]{4,}/iu.test(text) ||
    /\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/u.test(text);
}

export async function stageApprovedInputs(
  projectRoot: string,
  policy: HostStagingPolicy,
  approved: readonly ApprovedStagingInput[],
  readApprovedPath: (path: string) => Promise<string>,
) {
  if (!approved.length || approved.length > MAX_FILES) deny();
  const list = approved.map(item => ({ path: item.path, sha256: item.sha256 }));
  const parent = resolve(policy.privateParent);
  if (!isAbsolute(policy.privateParent) || inside(projectRoot, parent) || inside(parent, projectRoot)) deny();
  const parentStamp = await requirePrivate(parent, policy);
  const seenFiles = new Set<string>();
  const seenDirs = new Map<string, string>();
  const prepared: { parts: string[]; bytes: Buffer; sha256: string }[] = [];
  let total = 0;
  for (const {path, sha256} of list) {
    const parts = inputParts(path);
    if (!/^[a-f0-9]{64}$/.test(sha256)) deny();
    const key = parts.join('/').toLowerCase();
    if (seenFiles.has(key) || seenDirs.has(key)) deny();
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join('/'), dkey = d.toLowerCase();
      if (seenFiles.has(dkey) || (seenDirs.has(dkey) && seenDirs.get(dkey) !== d)) deny();
      seenDirs.set(dkey, d);
    }
    seenFiles.add(key);
    const content = await readApprovedPath(parts.join('/'));
    const bytes = Buffer.from(content, 'utf8');
    if (knownSecret(content) || digest(bytes) !== sha256) deny();
    total += bytes.length;
    if (total > MAX_TOTAL_BYTES) deny();
    prepared.push({ parts, bytes, sha256 });
  }

  const runId = randomUUID();
  const stage = join(parent, 'run-' + runId);
  if (!sameStamp(parentStamp, await requirePrivate(parent, policy))) deny();
  await mkdir(stage, { mode: 0o700 });
  const stamp = await genuineDirectory(stage);
  let removed = false;
  async function cleanup() {
    if (removed) return;
    if (!sameStamp(parentStamp, await genuineDirectory(parent)) ||
        !sameStamp(stamp, await genuineDirectory(stage))) deny();
    await rm(stage, { recursive: true });
    removed = true;
  }
  try {
    await requirePrivate(stage, policy);
    for (const file of prepared) {
      if (!sameStamp(stamp, await requirePrivate(stage, policy))) deny();
      let destination = stage;
      for (const part of file.parts.slice(0, -1)) {
        destination = join(destination, part);
        await mkdir(destination, { mode: 0o700 }).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== 'EEXIST') throw err;
        });
        await requirePrivate(destination, policy);
      }
      const path = join(destination, file.parts.at(-1)!);
      await writeFile(path, file.bytes, { flag: 'wx', mode: 0o600 });
      const checked = await lstat(path, { bigint: true });
      if (!checked.isFile() || checked.isSymbolicLink() || checked.nlink !== 1n ||
          !samePath(path, await realpath(path))) deny();
      if (process.platform === 'win32') {
        if (await policy.verifyWindowsPrivateAcl?.(path) !== true) deny();
      } else if (!process.getuid || checked.uid !== BigInt(process.getuid()) || (checked.mode & 0o077n)) deny();
    }
    if (!sameStamp(stamp, await requirePrivate(stage, policy))) deny();
    return { runId, directory: stage, files: prepared.map(f => ({
      relativePath: f.parts.join('/'), size: f.bytes.length, sha256: f.sha256,
    })), cleanup };
  } catch (e) {
    await cleanup();
    throw e;
  }
}
