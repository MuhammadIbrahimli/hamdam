// Trusted host only. Not an OS sandbox; same-account file replacement is outside
// this trust boundary. Never return this store, path, or records to the model.
import Database from 'better-sqlite3';
import { chmodSync, closeSync, constants, lstatSync, openSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';

export type CheckpointStatus = 'prepared' | 'applied' | 'undone';
export type CheckpointRecord = { id: string; status: CheckpointStatus; payload: unknown };
const MAX_ENTRIES = 32;
const MAX_BYTES = 512 * 1024;
const nameOk = (s: string) => /^[A-Za-z0-9_-]{1,100}$/.test(s);
const comparable = (p: string) => process.platform === 'win32' ? p.toLowerCase() : p;
const deny = (): never => { throw new Error('Unsafe checkpoint journal configuration or transition'); };

function dirStamp(path: string) {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path)) deny();
  const clean = resolve(path);
  if (dirname(clean) === clean || comparable(realpathSync.native(clean)) !== comparable(clean)) deny();
  // Also reject a reparse/symlink ancestor that happens to resolve back to this path.
  for (let p = clean; dirname(p) !== p; p = dirname(p)) {
    const st = lstatSync(p);
    if (!st.isDirectory() || st.isSymbolicLink()) deny();
  }
  return { path: clean, st: lstatSync(clean, { bigint: true }) };
}
function contains(parent: string, child: string) {
  const r = relative(comparable(parent), comparable(child));
  return !r || (!isAbsolute(r) && r !== '..' && !r.startsWith('..' + sep));
}
function fileStamp(path: string) {
  const st = lstatSync(path, { bigint: true });
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1n) deny();
  if (process.getuid && (st.uid !== BigInt(process.getuid()) || (st.mode & 0o077n))) deny();
  return st;
}
function encode(payload: unknown) {
  const json = JSON.stringify(payload);
  if (json === undefined || Buffer.byteLength(json) > MAX_BYTES) deny();
  return json!;
}

export function openCheckpointJournal(input: {
  owner: string;
  canonicalWorkspaceRoot: string;
  hostStateDirectory: string;
  session: string;
  /** Windows POSIX mode is not an ACL check. Trusted host must verify owner-only ACL;
      omit to fail closed. This callback must never come from agent input. */
  verifyWindowsPrivateAcl?: (path: string) => boolean;
}) {
  if (!nameOk(input.session) || !input.owner || input.owner.length > 200) deny();
  const root = dirStamp(input.canonicalWorkspaceRoot);
  const state = dirStamp(input.hostStateDirectory);
  if (contains(root.path, state.path) || contains(state.path, root.path)) deny();
  const checkPrivate = (path: string) => {
    if (process.platform === 'win32') {
      if (!input.verifyWindowsPrivateAcl?.(path)) deny();
    } else {
      const st = lstatSync(path, { bigint: true });
      if (!process.getuid || st.uid !== BigInt(process.getuid()) || (st.mode & 0o077n)) deny();
    }
  };
  checkPrivate(state.path);
  const file = join(state.path, 'code-checkpoints.sqlite');
  try {
    const f = openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    closeSync(f);
    if (process.platform !== 'win32') chmodSync(file, 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  const initial = fileStamp(file);
  const check = () => {
    const currentRoot = dirStamp(root.path).st;
    const currentState = dirStamp(state.path).st;
    if (root.st.dev !== currentRoot.dev || root.st.ino !== currentRoot.ino ||
        state.st.dev !== currentState.dev || state.st.ino !== currentState.ino) deny();
    checkPrivate(state.path);
    const current = fileStamp(file);
    if (current.dev !== initial.dev || current.ino !== initial.ino) deny();
    checkPrivate(file);
    for (const suffix of ['-journal', '-wal', '-shm']) {
      try { fileStamp(file + suffix); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    }
  };
  check();
  const db = new Database(file, { fileMustExist: true });
  db.pragma('journal_mode = DELETE');
  db.pragma('synchronous = FULL');
  db.exec(`CREATE TABLE IF NOT EXISTS checkpoint_records(
    scope TEXT NOT NULL, id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('prepared','applied','undone')),
    body TEXT NOT NULL, PRIMARY KEY(scope,id)
  )`);
  const scope = createHash('sha256').update(JSON.stringify([
    input.owner, comparable(root.path), String(root.st.dev), String(root.st.ino), input.session,
  ])).digest('hex');
  const insert = db.transaction((id: string, body: string) => {
    const n = db.prepare('SELECT count(*) AS n FROM checkpoint_records WHERE scope=?').get(scope) as { n: number };
    if (n.n >= MAX_ENTRIES) deny();
    db.prepare("INSERT INTO checkpoint_records VALUES (?,?,'prepared',?)").run(scope, id, body);
  });
  const transition = (id: string, before: CheckpointStatus, after: CheckpointStatus, payload?: unknown) => {
    check();
    if (!nameOk(id)) deny();
    const result = payload === undefined
      ? db.prepare('UPDATE checkpoint_records SET status=? WHERE scope=? AND id=? AND status=?')
        .run(after, scope, id, before)
      : db.prepare('UPDATE checkpoint_records SET status=?,body=? WHERE scope=? AND id=? AND status=?')
        .run(after, encode(payload), scope, id, before);
    if (result.changes !== 1) deny();
  };
  const undo = db.transaction((id: string, prior: { id: string; payload: unknown }[]) => {
    transition(id, 'applied', 'undone');
    for (const row of prior) {
      if (row.id === id) deny();
      transition(row.id, 'applied', 'applied', row.payload);
    }
  });
  return {
    prepare(id: string, payload: unknown) { check(); if (!nameOk(id)) deny(); insert.immediate(id, encode(payload)); },
    markApplied(id: string, payload?: unknown) { transition(id, 'prepared', 'applied', payload); },
    markUndone(id: string, prior: { id: string; payload: unknown }[] = []) { undo.immediate(id, prior); },
    load(): CheckpointRecord[] {
      check();
      const rows = db.prepare('SELECT id,status,body FROM checkpoint_records WHERE scope=? ORDER BY rowid').all(scope) as
        { id: string; status: CheckpointStatus; body: string }[];
      return rows.map(({id, status, body}) => ({ id, status, payload: JSON.parse(body) as unknown }));
    },
    close() { db.close(); },
  };
}
