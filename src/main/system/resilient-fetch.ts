export interface ElectronIncomingMessageLike {
  statusCode: number;
  headers: Record<string, string | string[]>;
  on(event: 'data', listener: (chunk: Buffer | Uint8Array) => void): unknown;
  on(event: 'end' | 'aborted', listener: () => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  pause?(): void;
  resume?(): void;
}

export interface ElectronClientRequestLike {
  setHeader(name: string, value: string): void;
  write(chunk: Buffer | Uint8Array): void;
  end(): void;
  abort(): void;
  on(
    event: 'redirect',
    listener: (
      statusCode: number,
      method: string,
      redirectUrl: string,
      responseHeaders: Record<string, string | string[]>
    ) => void
  ): unknown;
  on(event: 'response', listener: (response: ElectronIncomingMessageLike) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

export interface ElectronWebRequestLike {
  onBeforeSendHeaders(
    listener: (
      details: { id: number; requestHeaders: Record<string, string | string[]> },
      callback: (response: { requestHeaders?: Record<string, string | string[]> }) => void
    ) => void
  ): void;
  onHeadersReceived(
    listener: (
      details: { id: number; responseHeaders?: Record<string, string | string[]> },
      callback: (response: Record<string, unknown>) => void
    ) => void
  ): void;
  onCompleted(listener: (details: { id: number }) => void): void;
  onErrorOccurred(listener: (details: { id: number }) => void): void;
}

export interface ElectronSessionLike {
  webRequest: ElectronWebRequestLike;
}

export interface ElectronClientRequestOptionsLike {
  url: string;
  method: string;
  session: ElectronSessionLike;
  redirect: RequestRedirect;
  credentials: 'include' | 'omit';
  referrerPolicy?: 'unsafe-url';
}

export interface ElectronNetDeps {
  request(options: ElectronClientRequestOptionsLike): ElectronClientRequestLike;
  getSession(): ElectronSessionLike;
}

interface SessionHookState {
  webReqIdToCorr: Map<number, string>;
  corrToRedirectSetCookie: Map<string, string[]>;
  seq: number;
}

const CORR_HEADER = 'x-qianli-internal-req-id';
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const MAX_TRACKED_REQUESTS = 2000;
const sessionHookStates = new WeakMap<ElectronSessionLike, SessionHookState>();

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_TRACKED_REQUESTS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function ensureSessionHooks(ses: ElectronSessionLike): SessionHookState {
  const existing = sessionHookStates.get(ses);
  if (existing) return existing;

  const state: SessionHookState = {
    webReqIdToCorr: new Map(),
    corrToRedirectSetCookie: new Map(),
    seq: 0
  };
  sessionHookStates.set(ses, state);

  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const reqHeaders = { ...details.requestHeaders };
    let corrId: string | null = null;
    for (const key of Object.keys(reqHeaders)) {
      if (key.toLowerCase() === CORR_HEADER) {
        const val = reqHeaders[key];
        corrId = Array.isArray(val) ? val[0] ?? null : val;
        delete reqHeaders[key];
      }
    }
    if (corrId) {
      setBounded(state.webReqIdToCorr, details.id, corrId);
    }
    callback({ requestHeaders: reqHeaders });
  });

  ses.webRequest.onHeadersReceived((details, callback) => {
    const corrId = state.webReqIdToCorr.get(details.id);
    if (corrId && details.responseHeaders) {
      const cookies: string[] = [];
      for (const [key, value] of Object.entries(details.responseHeaders)) {
        if (key.toLowerCase() !== 'set-cookie') continue;
        if (Array.isArray(value)) cookies.push(...value);
        else if (typeof value === 'string') cookies.push(value);
      }
      if (cookies.length > 0) {
        setBounded(state.corrToRedirectSetCookie, corrId, cookies);
      }
    }
    callback({});
  });

  const cleanupWebReq = (details: { id: number }) => {
    state.webReqIdToCorr.delete(details.id);
  };
  ses.webRequest.onCompleted(cleanupWebReq);
  ses.webRequest.onErrorOccurred(cleanupWebReq);

  return state;
}

function toHeaders(
  raw: Record<string, string | string[]> | undefined,
  extraSetCookies?: string[]
): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else if (typeof value === 'string') {
      headers.append(key, value);
    }
  }
  if (extraSetCookies && extraSetCookies.length > 0 && headers.getSetCookie().length === 0) {
    for (const cookie of extraSetCookies) headers.append('set-cookie', cookie);
  }
  return headers;
}

function buildResponse(body: BodyInit | null, status: number, headers: Headers, url: string): Response {
  const response = new Response(body, { status, headers });
  Object.defineProperty(response, 'url', { value: url, configurable: true });
  return response;
}

function toAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  return new DOMException('The operation was aborted.', 'AbortError');
}

function isValidStatus(status: number): boolean {
  return Number.isInteger(status) && status >= 200 && status <= 599;
}

async function normalizeBody(
  rawBody: BodyInit | null | undefined,
  headers: Headers
): Promise<Buffer | null> {
  if (rawBody === null || rawBody === undefined) return null;
  if (typeof rawBody === 'string') {
    if (!headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8');
    return Buffer.from(rawBody, 'utf8');
  }
  if (rawBody instanceof URLSearchParams) {
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
    }
    return Buffer.from(rawBody.toString(), 'utf8');
  }
  if (ArrayBuffer.isView(rawBody)) {
    return Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
  }
  if (rawBody instanceof ArrayBuffer) {
    return Buffer.from(rawBody);
  }
  const tempRes = new Response(rawBody);
  if (!headers.has('content-type') && tempRes.headers.has('content-type')) {
    headers.set('content-type', tempRes.headers.get('content-type')!);
  }
  return Buffer.from(await tempRes.arrayBuffer());
}

function resolveDefaultElectronNetDeps(): ElectronNetDeps {
  const electron = require('electron') as typeof import('electron');
  let cachedSession: ElectronSessionLike | null = null;
  return {
    getSession: () => {
      if (!cachedSession) {
        cachedSession = electron.session.fromPartition('qianli-net') as unknown as ElectronSessionLike;
      }
      return cachedSession;
    },
    request: (options) =>
      electron.net.request(
        options as unknown as Electron.ClientRequestConstructorOptions
      ) as unknown as ElectronClientRequestLike
  };
}

/**
 * 基于 Electron `net.request`（独立内存分区 `qianli-net`）实现标准 Fetch 契约：
 * 保留 Chromium 对系统代理/PAC/TLS 的支持，同时规避 Electron 45 `net.fetch`
 * 拦截 HTTPS→HTTP `Referer` 与 `redirect: 'manual'` 抛错并丢失 `Set-Cookie` 的缺陷。
 */
export function createElectronNetFetch(deps?: ElectronNetDeps): typeof fetch {
  let resolvedDeps = deps ?? null;

  return async (input, init) => {
    const isReq = input instanceof Request;
    const url = isReq ? input.url : input instanceof URL ? input.href : String(input);
    const method = (init?.method ?? (isReq ? input.method : 'GET')).toUpperCase();
    const redirect: RequestRedirect = init?.redirect ?? (isReq ? input.redirect : 'follow');
    const credentials = init?.credentials ?? (isReq ? input.credentials : 'same-origin');
    const signal = init?.signal ?? (isReq ? input.signal : undefined);
    signal?.throwIfAborted();

    const headers =
      init?.headers !== undefined ? new Headers(init.headers) : new Headers(isReq ? input.headers : undefined);
    const rawBody =
      method !== 'GET' && method !== 'HEAD'
        ? init?.body !== undefined
          ? init.body
          : isReq
            ? input.body
            : null
        : null;
    const bodyBuf = await normalizeBody(rawBody, headers);
    signal?.throwIfAborted();

    if (!resolvedDeps) resolvedDeps = resolveDefaultElectronNetDeps();
    const ses = resolvedDeps.getSession();
    const hookState = ensureSessionHooks(ses);
    const corrId = String(++hookState.seq);
    const hasExplicitReferer = headers.has('referer');

    return await new Promise<Response>((resolve, reject) => {
      let settled = false;
      let finalUrl = url;
      let streamClosed = false;
      let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
      let netReq: ElectronClientRequestLike | null = null;

      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
        hookState.corrToRedirectSetCookie.delete(corrId);
      };

      const finishStreamError = (err: unknown) => {
        if (streamClosed) return;
        streamClosed = true;
        const ctrl = streamController;
        streamController = null;
        cleanup();
        if (ctrl) {
          try {
            ctrl.error(err);
          } catch {
            // 流已被消费方取消或关闭
          }
        }
      };

      const onAbort = () => {
        if (!signal) return;
        const err = toAbortError(signal);
        if (!settled) {
          settled = true;
          cleanup();
          netReq?.abort();
          reject(err);
        } else if (streamController && !streamClosed) {
          finishStreamError(err);
          netReq?.abort();
        }
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        const req = resolvedDeps!.request({
          url,
          method,
          session: ses,
          redirect,
          credentials: credentials === 'include' ? 'include' : 'omit',
          ...(hasExplicitReferer ? { referrerPolicy: 'unsafe-url' as const } : {})
        });
        netReq = req;

        for (const [key, value] of headers.entries()) {
          req.setHeader(key, value);
        }
        if (redirect === 'manual') {
          req.setHeader(CORR_HEADER, corrId);
        }

        req.on('redirect', (statusCode, _method, redirectUrl, responseHeaders) => {
          if (redirect !== 'manual') {
            if (redirectUrl) finalUrl = redirectUrl;
            return;
          }
          if (settled) return;
          settled = true;
          if (!isValidStatus(statusCode)) {
            cleanup();
            req.abort();
            reject(new TypeError(`Invalid redirect status code: ${statusCode}`));
            return;
          }
          const capturedCookies = hookState.corrToRedirectSetCookie.get(corrId);
          cleanup();
          const resHeaders = toHeaders(responseHeaders, capturedCookies);
          if (!resHeaders.has('location') && redirectUrl) {
            resHeaders.set('location', redirectUrl);
          }
          req.abort();
          resolve(buildResponse(null, statusCode, resHeaders, finalUrl));
        });

        req.on('response', (res) => {
          if (settled) return;
          settled = true;
          const capturedCookies = hookState.corrToRedirectSetCookie.get(corrId);
          hookState.corrToRedirectSetCookie.delete(corrId);

          const status = res.statusCode;
          if (!isValidStatus(status)) {
            cleanup();
            req.abort();
            reject(new TypeError(`Invalid response status code: ${status}`));
            return;
          }
          const resHeaders = toHeaders(res.headers, capturedCookies);

          if (method === 'HEAD' || NULL_BODY_STATUSES.has(status)) {
            res.on('data', () => {});
            res.on('end', cleanup);
            res.on('aborted', cleanup);
            res.on('error', cleanup);
            resolve(buildResponse(null, status, resHeaders, finalUrl));
            return;
          }

          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
              res.on('data', (chunk) => {
                if (streamClosed) return;
                controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
                if (controller.desiredSize !== null && controller.desiredSize <= 0) {
                  res.pause?.();
                }
              });
              res.on('end', () => {
                if (streamClosed) return;
                streamClosed = true;
                streamController = null;
                cleanup();
                try {
                  controller.close();
                } catch {
                  // 流已被关闭
                }
              });
              res.on('aborted', () => {
                finishStreamError(new TypeError('Upstream response aborted'));
              });
              res.on('error', (err) => {
                finishStreamError(err);
              });
            },
            pull() {
              res.resume?.();
            },
            cancel() {
              streamClosed = true;
              streamController = null;
              cleanup();
              req.abort();
            }
          });

          resolve(buildResponse(body, status, resHeaders, finalUrl));
        });

        req.on('error', (err) => {
          if (!settled) {
            settled = true;
            cleanup();
            reject(err);
          } else if (streamController && !streamClosed) {
            finishStreamError(err);
          }
        });

        if (signal?.aborted) {
          onAbort();
          return;
        }
        if (bodyBuf && bodyBuf.length > 0) {
          req.write(bodyBuf);
        }
        req.end();
      } catch (err) {
        if (!settled) {
          settled = true;
          cleanup();
          reject(err);
        }
      }
    });
  };
}

interface FetchOptions {
  primaryFetch?: typeof fetch;
  directFetch?: typeof fetch;
  allowDirect?: boolean;
  isReadOnly?: (request: Request) => boolean;
}

export function createResilientFetch(options: FetchOptions = {}): typeof fetch {
  const direct = options.directFetch ?? globalThis.fetch;
  const primary =
    options.primaryFetch ?? (process.versions.electron ? createElectronNetFetch() : globalThis.fetch);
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
