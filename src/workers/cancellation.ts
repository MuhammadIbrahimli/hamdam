/** Active runs in the single supported Hamdam server. An owner stop is
 * attached to the particular run, so a quick resume cannot revive it. */
const activeRuns = new Map<number, AbortController>();

export class WorkerDeadline extends Error {
  constructor() { super('Время фонового запуска истекло.'); }
}

export function beginWorkerRun(taskId: number, timeoutMs: number, onDeadline: () => void) {
  const controller = new AbortController();
  activeRuns.set(taskId, controller);
  const timer = setTimeout(() => {
    if (controller.signal.aborted) return;
    controller.abort(new WorkerDeadline());
    onDeadline();
  }, timeoutMs);
  timer.unref?.();
  controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  return {
    signal: controller.signal,
    stopClock: () => clearTimeout(timer),
    release() {
      clearTimeout(timer);
      if (activeRuns.get(taskId) === controller) activeRuns.delete(taskId);
    },
  };
}

/** Returns true if a worker was still running; an already dispatched
 * external action may have taken effect despite the local stop. */
export function abortWorkerRun(taskId: number): boolean {
  const controller = activeRuns.get(taskId);
  if (!controller) return false;
  controller.abort(new Error('Задача остановлена владельцем.'));
  return true;
}
