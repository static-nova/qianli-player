interface FetchOptions {
  primaryFetch?: typeof fetch;
  directFetch?: typeof fetch;
  allowDirect?: boolean;
  isReadOnly?: (request: Request) => boolean;
}

export function createResilientFetch(options: FetchOptions = {}): typeof fetch {
  const direct = options.directFetch ?? globalThis.fetch;
  const primary = options.primaryFetch ?? (process.versions.electron
    ? (input, init) => (require('electron') as typeof import('electron')).net.fetch(input instanceof URL ? input.href : input, init)
    : globalThis.fetch);
  if (primary === direct || !options.allowDirect || !options.isReadOnly) return primary;
  const isReadOnly = options.isReadOnly;

  return async (input, init) => {
    const request = new Request(input, init);
    request.signal.throwIfAborted();
    if (!isReadOnly(request)) return primary(request);
    const backup = request.clone();
    try {
      const response = await primary(request);
      void backup.body?.cancel().catch(() => {});
      return response;
    } catch (err) {
      if (request.signal.aborted || !(err instanceof TypeError) || err.name !== 'TypeError') {
        void backup.body?.cancel().catch(() => {});
        throw err;
      }
    }
    backup.signal.throwIfAborted();
    return direct(backup);
  };
}
