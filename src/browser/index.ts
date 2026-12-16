import type { BrowserDriver, BrowserTab, PageSnapshot } from './types.ts';

let driver: BrowserDriver | undefined;

/** Tests plug in a fake browser here. */
export function useBrowser(next: BrowserDriver | undefined): void {
  driver = next;
  snapshots.clear();
}

/** The real browser starts on first use, so the app runs fine without one installed. */
export async function browser(): Promise<BrowserDriver> {
  if (!driver) {
    const { PlaywrightDriver } = await import('./playwright.ts');
    driver = new PlaywrightDriver();
  }
  return driver;
}

export function currentDriver(): BrowserDriver | undefined {
  return driver;
}

/**
 * The last page the model saw in each tab. Approval checks read it to judge a
 * press by its label, and a press is refused if the label changed since.
 */
const snapshots = new Map<string, PageSnapshot>();

export function tabKey(userId: number, key: string): string {
  return `${userId}:${key}`;
}

export function rememberSnapshot(userId: number, key: string, tab: BrowserTab, snapshot: PageSnapshot): void {
  if (currentDriver()?.openTab(userId, key) !== tab) return;
  snapshots.set(tabKey(userId, key), snapshot);
}

export function lastSnapshot(userId: number, key: string): PageSnapshot | undefined {
  return snapshots.get(tabKey(userId, key));
}


export function forgetSnapshot(userId: number, key: string): void {
  snapshots.delete(tabKey(userId, key));
}

export async function disposeTaskBrowser(userId: number, taskId: number): Promise<void> {
  const key = `task-${taskId}`;
  forgetSnapshot(userId, key);
  await currentDriver()?.dispose(userId, key);
}
