export async function startBrowserBridge(): Promise<() => Promise<void>> {
  return async () => {};
}

export async function browserRequest(method: string, _args: Record<string, unknown>): Promise<unknown> {
  if (method === 'status') return { connected: false, tabConnected: false };
  throw new Error('Chrome companion is unavailable in this preview.');
}
