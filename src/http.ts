/** Outgoing HTTP for API clients (Google, ...). Tests swap in a fake. */
let override: typeof fetch | undefined;

export function useHttp(next: typeof fetch | undefined): void {
  override = next;
}

export function http(input: string | URL, init?: RequestInit): Promise<Response> {
  return (override ?? fetch)(input, init);
}
