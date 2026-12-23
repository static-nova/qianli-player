interface FetchOptions {
  primaryFetch?: typeof fetch;
  directFetch?: typeof fetch;
}

export function createResilientFetch(options: FetchOptions = {}): typeof fetch {
  const direct = options.directFetch ?? globalThis.fetch;
  const primary = options.primaryFetch ?? (process.versions.electron
    ? (input, init) => (require('electron') as typeof import('electron')).net.fetch(input instanceof URL ? input.href : input, init)
    : globalThis.fetch);
  if (primary === direct) return direct;

  return async (input, init) => {
    const request = new Request(input, init);
    request.signal.throwIfAborted();
    // Clone before the first transport can consume a POST body.
    const backup = request.clone();
    try {
      const response = await primary(request);
      if (response.status !== 407) {
        void backup.body?.cancel().catch(() => {});
        return response;
      }
      void response.body?.cancel().catch(() => {});
    } catch (err) {
      if (request.signal.aborted || (err as Error | null)?.name === 'AbortError') {
        void backup.body?.cancel().catch(() => {});
        throw err;
      }
    }
    backup.signal.throwIfAborted();
    return direct(backup);
  };
}
