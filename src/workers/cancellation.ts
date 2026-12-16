/** Active runs in the single supported Hamdam server. An owner stop is
 * attached to the particular run, so a quick resume cannot revive it. */
const activeRuns = new Map<number, AbortController>();

export function beginWorkerRun(taskId: number) {
  const controller = new AbortController();
  activeRuns.set(taskId, controller);
  return {
    signal: controller.signal,
    release() {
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
