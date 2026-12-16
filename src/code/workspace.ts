import { stageApprovedInputs, type ApprovedStagingInput, type HostStagingPolicy } from './sandbox-staging.ts';
// Local prototype. Only trusted host code may construct a workspace or submit
// an approval. This is not an OS sandbox and it must not be exposed to a shell.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, opendir, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { TextDecoder } from 'node:util';
import { z } from 'zod';
import { openCheckpointJournal } from './checkpoint-journal.ts';

export type WorkspaceMode = 'ask' | 'auto-edit' | 'plan';
export type FileAction =
  | { kind: 'write'; path: string; content: string }
  | { kind: 'edit'; path: string; edits: { from: string; to: string }[] };
type Stamp = { dev: bigint; ino: bigint };
type Snapshot = { bytes: Buffer; stamp: Stamp; mode: number };
type Planned = {
  path: string; before: Snapshot | null; after: Buffer; parent: Stamp;
  requiresApproval: boolean; expiry: number;
};
type Saved = Omit<Planned, 'expiry' | 'requiresApproval'> & { afterStamp: Stamp };
type Journal = ReturnType<typeof openCheckpointJournal>;
type JournalConfig = Omit<Parameters<typeof openCheckpointJournal>[0], 'owner' | 'canonicalWorkspaceRoot'>;
const savedStampSchema = z.object({ dev: z.string().regex(/^\d{1,32}$/), ino: z.string().regex(/^\d{1,32}$/) });
const savedChangeSchema = z.object({
  path: z.string(),
  before: z.object({ bytes: z.string(), stamp: savedStampSchema, mode: z.number().int().min(0).max(0o777) }).nullable(),
  after: z.string(), parent: savedStampSchema, afterStamp: savedStampSchema.optional(),
});
const stampData = (s: Stamp) => ({ dev: String(s.dev), ino: String(s.ino) });
const loadStamp = (s: z.infer<typeof savedStampSchema>) => ({ dev: BigInt(s.dev), ino: BigInt(s.ino) });
function journalData(p: Omit<Saved, 'afterStamp'>, afterStamp?: Stamp) {
  return { path: p.path, before: p.before ? { bytes: p.before.bytes.toString('base64'),
    stamp: stampData(p.before.stamp), mode: p.before.mode } : null,
    after: p.after.toString('base64'), parent: stampData(p.parent),
    afterStamp: afterStamp && stampData(afterStamp) };
}
const MAX_BYTES = 128 * 1024;
const MAX_STEPS = 32;
const APPROVAL_LIFETIME_MS = 10 * 60_000;

function deny(): never { throw new Error('Операция с папкой отклонена.'); }
function sameStamp(a: Stamp, b: Stamp) { return a.ino === b.ino && a.dev === b.dev; }
function sameSnapshot(a: Snapshot | null, b: Snapshot | null) {
  return a === null || b === null ? a === b : sameStamp(a.stamp, b.stamp) && a.bytes.equals(b.bytes);
}
function missing(e: unknown) { return (e as NodeJS.ErrnoException | null)?.code === 'ENOENT'; }
function pieces(path: string): string[] {
  if (!path || path.length > 432 || /[\x00-\x1f\x7f<>:"|?*~]/u.test(path)) deny();
  const parts = path.split(/[\\/]/);
  for (const component of parts) {
    const name = component.toLowerCase();
    if (!component || /[ .]$/.test(component) || name === '.' || name === '..' ||
        /^(?:con|prn|aux|nul|clock\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/.test(name) ||
        /^(?:\.env(?:\.|$)|\.git$|\.ssh$|\.aws$|\.gnupg$|\.hamdam|appdata$|windows$|program files(?: \(x86\))?$|programdata$|secrets?$|credentials?|browser profiles?$|login data$|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.|$))/i.test(name) ||
        /\.(?:pem|key|pfx|p12|reg|kdbx)$/i.test(name) || /^[a-z]:/i.test(name)) deny();
  }
  return parts;
}
function safeText(bytes: Buffer): string {
  if (bytes.length > MAX_BYTES || bytes.includes(0)) deny();
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { deny(); }
  if (/[\x01-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(text)) deny();
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk|rk)-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[\w]{30,}|\bAKIA[A-Z0-9]{16}\b|\bxox[abpr]-[\w-]{10,}|\b[Aa]uthorization\s*:\s*[Bb]earer\s+\S+|\b(?:password|api[_-]?key|access[_-]?token)\s*=\s*\S{8,}/u.test(text)) deny();
  return text;
}
function fingerprint(bytes: Buffer) { return createHash('sha256').update(bytes).digest('hex'); }
function preferredEol(text: string): '\n' | '\r\n' {
  return text.includes('\r\n') && !text.replace(/\r\n/g, '').includes('\n') ? '\r\n' : '\n';
}

export class CodeWorkspace {
  private readonly proposals = new Map<string, Planned>();
  private readonly checkpoints = new Map<string, Saved>();
  private readonly uncertain = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly owner: string,
    private readonly root: string,
    private readonly rootStamp: Stamp,
    private readonly mode: WorkspaceMode,
    private readonly journal?: Journal,
  ) {}

  static async open(owner: string, ownerSelectedRoot: string, mode: WorkspaceMode = 'ask', persistence?: JournalConfig) {
    if (!owner || !isAbsolute(ownerSelectedRoot) || !['ask', 'auto-edit', 'plan'].includes(mode) ||
        /^[\\/]{2}/.test(ownerSelectedRoot)) deny();
    const selected = resolve(ownerSelectedRoot);
    const canonical = await realpath(selected);
    // Canonical differences from Windows casing are harmless; redirected paths are not.
    const comparable = (p: string) => process.platform === 'win32' ? p.toLowerCase() : p;
    if (dirname(selected) === selected || comparable(selected) !== comparable(canonical)) deny();
    const st = await lstat(selected, { bigint: true });
    if (!st.isDirectory() || st.isSymbolicLink()) deny();
    // A selected project itself must not be a protected location.
    const drive = process.platform === 'win32' ? canonical.slice(3) : canonical.slice(1);
    pieces(drive);
    const journal = persistence && openCheckpointJournal({ ...persistence, owner, canonicalWorkspaceRoot: canonical });
    const workspace = new CodeWorkspace(owner, canonical, st, mode, journal);
    try {
      for (const row of journal?.load() ?? []) {
        if (row.status === 'undone') continue;
        const p = savedChangeSchema.parse(row.payload);
        pieces(p.path);
        if (row.status === 'prepared') {
          // After a crash, the intent might already have changed the file.
          // Do not retry or undo it automatically.
          workspace.uncertain.add(workspace.pathKey(p.path));
          continue;
        }
        if (!p.afterStamp) deny();
        const after = Buffer.from(p.after, 'base64');
        safeText(after);
        const before = p.before && { bytes: Buffer.from(p.before.bytes, 'base64'),
          mode: p.before.mode, stamp: loadStamp(p.before.stamp) };
        if (before) safeText(before.bytes);
        workspace.checkpoints.set(row.id, { path: p.path, before, after,
          parent: loadStamp(p.parent), afterStamp: loadStamp(p.afterStamp) });
      }
      return workspace;
    } catch (e) {
      journal?.close();
      throw e;
    }
  }

  async close(owner: string) {
    this.checkOwner(owner);
    await this.exclusive(async () => { this.journal?.close(); });
  }

  private pathKey(p: string) { return p.replace(/\\/g, '/').toLowerCase(); }

  private checkOwner(owner: string) { if (this.owner !== owner) deny(); }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.queue.then(fn);
    this.queue = result.catch(() => {});
    return result;
  }

  private async resolvePath(path: string) {
    const parts = pieces(path);
    const name = parts.pop()!;
    let dir = this.root;
    const rootNow = await lstat(dir, { bigint: true });
    if (rootNow.isSymbolicLink() || !rootNow.isDirectory() || !sameStamp(rootNow, this.rootStamp)) deny();
    let parent = rootNow;
    for (const part of parts) {
      dir = join(dir, part);
      parent = await lstat(dir, { bigint: true });
      if (parent.isSymbolicLink() || !parent.isDirectory()) deny();
    }
    const canonical = await realpath(dir);
    const diff = relative(this.root, canonical);
    if (diff === '..' || diff.startsWith('..' + sep) || isAbsolute(diff) || relative(dir, canonical)) deny();
    return { parent, dir: canonical, file: join(canonical, name) };
  }

  private async snapshot(file: string): Promise<Snapshot | null> {
    const st = await lstat(file, { bigint: true }).catch(e => { if (missing(e)) return null; throw e; });
    if (!st) return null;
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1n || st.size > BigInt(MAX_BYTES) ||
        relative(file, await realpath(file))) deny();
    const fd = await open(file, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW));
    try {
      const current = await fd.stat({ bigint: true });
      if (!current.isFile() || current.nlink !== 1n || !sameStamp(st, current)) deny();
      const bytes = Buffer.alloc(MAX_BYTES + 1);
      let at = 0;
      while (at < bytes.length) {
        const { bytesRead } = await fd.read(bytes, at, bytes.length - at, at);
        if (!bytesRead) break;
        at += bytesRead;
      }
      if (at > MAX_BYTES) deny();
      const end = await fd.stat({ bigint: true });
      if (current.mtimeNs !== end.mtimeNs || current.ctimeNs !== end.ctimeNs || end.nlink !== 1n) deny();
      return { bytes: bytes.subarray(0, at), stamp: current, mode: Number(current.mode & 0o777n) };
    } finally { await fd.close(); }
  }

  /** Trusted host call after an owner-approved list and fingerprints, never an agent tool. */
  async stageSandboxInput(owner: string, policy: HostStagingPolicy, approved: readonly ApprovedStagingInput[]) {
    this.checkOwner(owner);
    return this.exclusive(() => stageApprovedInputs(this.root, policy, approved, path => this.read(owner, path)));
  }

  async read(owner: string, path: string) {
    this.checkOwner(owner);
    const hit = await this.snapshot((await this.resolvePath(path)).file);
    if (!hit) deny();
    return safeText(hit.bytes);
  }

  async list(owner: string, folder = '') {
    this.checkOwner(owner);
    const parts = folder === '' ? [] : pieces(folder);
    const path = parts.join('/');
    const loc = await this.resolvePath(path ? path + '/_guard' : '_guard');
    const files: { path: string; kind: 'file' | 'directory' }[] = [];
    let examined = 0, truncated = false;
    for await (const entry of await opendir(loc.dir)) {
      if (++examined > 192) { truncated = true; break; }
      if ((!entry.isFile() && !entry.isDirectory()) || entry.isSymbolicLink() ||
          /^(?:node_modules|vendor|dist|coverage|\.cache)$/i.test(entry.name)) continue;
      const candidate = path ? path + '/' + entry.name : entry.name;
      try {
        const resolved = await this.resolvePath(candidate);
        const stat = await lstat(resolved.file, { bigint: true });
        if (stat.isSymbolicLink() || relative(resolved.file, await realpath(resolved.file))) continue;
        if (stat.isDirectory()) files.push({ path: candidate, kind: 'directory' });
        else if (stat.isFile() && stat.nlink === 1n && stat.size <= BigInt(MAX_BYTES))
          files.push({ path: candidate, kind: 'file' });
      } catch { /* Protected, missing and unreadable entries are not reported. */ }
    }
    return { entries: files.sort((a, b) => a.path.localeCompare(b.path)), truncated };
  }

  async glob(owner: string, namePattern = '*', folder = '') {
    this.checkOwner(owner);
    // Name-only * and ? matcher. Recursion is bounded independently of pattern.
    if (namePattern.length < 1 || namePattern.length > 100 || /[\\/:<>|\[\]\x00-\x1f]/u.test(namePattern)) deny();
    if (folder) pieces(folder);
    const matches = (name: string) => {
      let previous = new Uint8Array(name.length + 1);
      previous[0] = 1;
      for (const c of namePattern.split('')) {
        const row = new Uint8Array(name.length + 1);
        if (c === '*') row[0] = previous[0];
        for (let i = 1; i <= name.length; i++) row[i] = c === '*'
          ? previous[i] || row[i - 1]
          : (c === '?' || c === name[i - 1]) ? previous[i - 1] : 0;
        previous = row;
      }
      return previous[name.length] === 1;
    };
    const dirs = [{ path: folder, depth: 0 }], files: string[] = [];
    let index = 0, truncated = false;
    for (; index < dirs.length && index < 32; index++) {
      const dir = dirs[index];
      const result = await this.list(owner, dir.path);
      truncated ||= result.truncated;
      for (const entry of result.entries) {
        if (entry.kind === 'directory') {
          if (dir.depth >= 8 || dirs.length >= 32) truncated = true;
          else dirs.push({ path: entry.path, depth: dir.depth + 1 });
        } else if (matches(entry.path.split('/').at(-1)!)) {
          if (files.length >= 96) return { files, truncated: true };
          files.push(entry.path);
        }
      }
    }
    return { files, truncated: truncated || index < dirs.length };
  }

  async search(owner: string, literal: string, namePattern = '*', folder = '') {
    this.checkOwner(owner);
    if (!literal || literal.length > 180 || /[\r\n]/u.test(literal)) deny();
    const candidates = await this.glob(owner, namePattern, folder);
    const results: { path: string; line: number; excerpt: string }[] = [];
    let bytes = 0, truncated = candidates.truncated || candidates.files.length > 48;
    for (const path of candidates.files.slice(0, 48)) {
      let contents: string;
      try { contents = await this.read(owner, path); }
      catch { continue; }
      bytes += Buffer.byteLength(contents);
      if (bytes > 1024 * 1024) { truncated = true; break; }
      const lines = contents.split(/\r?\n/u);
      for (const [i, line] of lines.entries()) {
        const offset = line.indexOf(literal);
        if (offset < 0) continue;
        if (results.length >= 80) return { results, truncated: true };
        results.push({ path, line: i + 1, excerpt: line.slice(Math.max(0, offset - 40), offset + literal.length + 70) });
      }
    }
    return { results, truncated };
  }

  async propose(owner: string, action: FileAction) {
    this.checkOwner(owner);
    // Copy model-controlled proposal values before the first await.
    const input = structuredClone(action);
    return this.exclusive(async () => {
      for (const [id, p] of this.proposals) if (p.expiry <= Date.now()) this.proposals.delete(id);
      if (this.proposals.size >= MAX_STEPS) deny();
      if (this.uncertain.has(this.pathKey(input.path))) deny();
      const loc = await this.resolvePath(input.path);
      const hit = await this.snapshot(loc.file);
      const before = hit ? safeText(hit.bytes) : null;
      let after: string;
      const adapt = (text: string) => preferredEol(before ?? '') === '\r\n' ? text.replace(/\r?\n/g, '\r\n') : text;
      if (input.kind === 'write') {
        after = adapt(input.content);
      } else if (input.kind === 'edit') {
        if (before === null || !input.edits.length || input.edits.length > 20) deny();
        after = before;
        for (const edit of input.edits) {
          const from = adapt(edit.from), to = adapt(edit.to);
          if (!from || from.length > MAX_BYTES || to.length > MAX_BYTES) deny();
          const at = after.indexOf(from);
          if (at < 0 || after.indexOf(from, at + 1) >= 0) deny();
          after = after.slice(0, at) + to + after.slice(at + from.length);
          if (after.length > MAX_BYTES) deny();
        }
      } else deny();
      const bytes = Buffer.from(after);
      safeText(bytes);
      if (hit?.bytes.equals(bytes)) deny();
      const id = randomUUID(), requiresApproval = this.mode !== 'auto-edit';
      this.proposals.set(id, { path: input.path, before: hit, after: bytes, parent: loc.parent,
        requiresApproval, expiry: Date.now() + APPROVAL_LIFETIME_MS });
      return { id, path: input.path, requiresApproval, before, after };
    });
  }

  private async replace(path: string, parent: Stamp, expected: Snapshot | null, bytes: Buffer, perms: number) {
    const loc = await this.resolvePath(path);
    if (!sameStamp(loc.parent, parent) || !sameSnapshot(expected, await this.snapshot(loc.file))) deny();
    const scratch = join(loc.dir, '.hamdam-tmp-' + randomUUID());
    const fd = await open(scratch, 'wx', perms);
    let stamp: Stamp;
    try {
      try {
        await fd.writeFile(bytes);
        await fd.sync();
        stamp = await fd.stat({ bigint: true });
      } finally { await fd.close(); }
      const check = await this.resolvePath(path);
      if (!sameStamp(check.parent, parent) || !sameSnapshot(expected, await this.snapshot(check.file))) deny();
      if (expected) await rename(scratch, check.file);
      else await link(scratch, check.file); // atomic creation, never clobber an existing target
      return stamp;
    } finally {
      await unlink(scratch).catch(e => { if (!missing(e)) throw e; });
    }
  }

  async reject(owner: string, id: string) {
    this.checkOwner(owner);
    await this.exclusive(async () => { this.proposals.delete(id); });
  }

  async apply(owner: string, id: string, approved = false) {
    this.checkOwner(owner);
    return this.exclusive(async () => {
      const p = this.proposals.get(id);
      if (!p || p.expiry <= Date.now() || this.mode === 'plan' ||
          (p.requiresApproval && approved !== true) || this.checkpoints.size >= MAX_STEPS) deny();
      this.proposals.delete(id); // an approved intent is consumed even if the disk changed
      const pathKey = this.pathKey(p.path);
      if (this.uncertain.has(pathKey)) deny();
      const checkpoint = randomUUID();
      if (this.journal) {
        this.journal.prepare(checkpoint, journalData(p));
        this.uncertain.add(pathKey);
      }
      const afterStamp = await this.replace(p.path, p.parent, p.before, p.after, p.before?.mode ?? 0o600);
      this.journal?.markApplied(checkpoint, journalData(p, afterStamp));
      this.uncertain.delete(pathKey);
      this.checkpoints.set(checkpoint, { path: p.path, parent: p.parent, before: p.before, after: p.after, afterStamp });
      return { checkpoint, hash: fingerprint(p.after) };
    });
  }

  async undo(owner: string, checkpoint: string, approved = false) {
    this.checkOwner(owner);
    return this.exclusive(async () => {
      const saved = this.checkpoints.get(checkpoint);
      if (!saved || approved !== true || this.mode === 'plan') deny();
      if (this.uncertain.has(this.pathKey(saved.path))) deny();
      const now = await this.resolvePath(saved.path);
      const hit = await this.snapshot(now.file);
      if (!sameStamp(now.parent, saved.parent) || !hit ||
          !sameStamp(hit.stamp, saved.afterStamp) || !hit.bytes.equals(saved.after)) deny();
      const updates: { id: string; payload: unknown }[] = [];
      if (saved.before) {
        const restored = await this.replace(saved.path, saved.parent, hit, saved.before.bytes, saved.before.mode);
        // Rewinding a second edit recreates the previous inode. Keep the earlier
        // checkpoint usable only if it targeted precisely that prior inode.
        for (const [previousId, prior] of this.checkpoints) {
          if (prior !== saved && sameStamp(prior.afterStamp, saved.before.stamp) &&
              prior.path === saved.path && prior.after.equals(saved.before.bytes)) {
            prior.afterStamp = restored;
            updates.push({ id: previousId, payload: journalData(prior, restored) });
          }
        }
      } else {
        await unlink(now.file); // undo of a creation counts as deletion, always approved
      }
      this.journal?.markUndone(checkpoint, updates);
      this.checkpoints.delete(checkpoint);
    });
  }
}
