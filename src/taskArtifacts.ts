import { and, asc, count, eq } from 'drizzle-orm';
import { db, schema } from './db/index.ts';
import { findTask } from './tasks.ts';

export const ARTIFACT_MAX_BYTES = 12_000;
export const ARTIFACT_MAX_COUNT = 12;
const filename = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}\.(?:txt|md|csv|json|html)$/;
const artifacts = schema.taskArtifacts;

function scope(userId: number, taskId: number) {
  return and(eq(artifacts.userId, userId), eq(artifacts.taskId, taskId));
}

export function listTaskArtifacts(userId: number, taskId: number) {
  if (!findTask(userId, taskId)) return [];
  return db().select({ name: artifacts.name, byteLength: artifacts.byteLength })
    .from(artifacts).where(scope(userId, taskId)).orderBy(asc(artifacts.name)).all();
}

export function readTaskArtifact(userId: number, taskId: number, name: string) {
  if (!filename.test(name) || !findTask(userId, taskId)) return undefined;
  return db().select().from(artifacts).where(and(scope(userId, taskId), eq(artifacts.name, name))).get();
}

export function saveTaskArtifact(userId: number, taskId: number, name: string, content: string) {
  if (!filename.test(name)) return { ok: false as const, message: 'Укажи простое имя файла: латиница, цифры, дефис; расширение txt, md, csv, json или html.' };
  const byteLength = Buffer.byteLength(content, 'utf8');
  if (byteLength === 0 || byteLength > ARTIFACT_MAX_BYTES) return { ok: false as const, message: 'Допускается непустой текстовый файл до 12 000 байт.' };
  return db().transaction((tx) => {
    const task = findTask(userId, taskId);
    if (!task || task.state !== 'working') return { ok: false as const, message: 'Задача не в работе.' };
    const quantity = tx.select({ value: count() }).from(artifacts).where(scope(userId, taskId)).get()?.value ?? 0;
    if (quantity >= ARTIFACT_MAX_COUNT) return { ok: false as const, message: 'В задаче уже 12 файлов.' };
    const saved = tx.insert(artifacts).values({ userId, taskId, name, content, byteLength })
      .onConflictDoNothing().returning({ name: artifacts.name }).get();
    if (!saved) return { ok: false as const, message: 'Такой файл уже есть. Для новой версии выбери другое имя.' };
    return { ok: true as const, name, byteLength };
  }, { behavior: 'immediate' });
}
