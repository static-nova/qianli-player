import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  createElectronNetFetch,
  createResilientFetch,
  type ElectronClientRequestOptionsLike,
  type ElectronNetDeps,
  type ElectronSessionLike
} from '@main/system/resilient-fetch';

const url = 'https://example.com/rpc';

it.each(['GET', 'POST'])('默认禁止重放 %s', async method => {
  const directFetch = vi.fn<typeof fetch>();
  const primaryFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline'));
  await expect(createResilientFetch({ primaryFetch, directFetch })(url, { method })).rejects.toThrow('offline');
  expect(directFetch).not.toHaveBeenCalled();
});

it('只读 POST 同时获得直连许可时最多重试一次', async () => {
  const primaryFetch = vi.fn<typeof fetch>(async input => {
    expect(await (input as Request).text()).toBe('payload');
    throw new TypeError('disconnected');
  });
  const directFetch = vi.fn<typeof fetch>(async input => {
    const request = input as Request;
    expect(request.redirect).toBe('manual');
    expect(request.headers.get('x-test')).toBe('yes');
    return new Response(await request.text());
  });
  const request = createResilientFetch({ primaryFetch, directFetch, allowDirect: true, isReadOnly: () => true });
  const result = await request(url, { method: 'POST', headers: { 'X-Test': 'yes' }, body: 'payload', redirect: 'manual' });
  expect(await result.text()).toBe('payload');
  expect(primaryFetch).toHaveBeenCalledOnce();
  expect(directFetch).toHaveBeenCalledOnce();
});

it.each([200, 403, 404, 407, 429, 500])('does not retry status %i', async status => {
  const directFetch = vi.fn<typeof fetch>();
  const request = createResilientFetch({ primaryFetch: async () => new Response(null, { status }), directFetch, allowDirect: true, isReadOnly: () => true });
  expect((await request(url)).status).toBe(status);
  expect(directFetch).not.toHaveBeenCalled();
});

it('honors cancellation during the first attempt', async () => {
  const directFetch = vi.fn<typeof fetch>();
  const controller = new AbortController();
  const request = createResilientFetch({ primaryFetch: async () => {
    controller.abort();
    throw new DOMException('cancel', 'AbortError');
  }, directFetch });
  await expect(request(url, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(directFetch).not.toHaveBeenCalled();
});

class MockIncomingMessage extends EventEmitter {
  statusCode: number;
  headers: Record<string, string | string[]>;
  paused = false;
  resumed = 0;

  constructor(statusCode: number, headers: Record<string, string | string[]> = {}) {
    super();
    this.statusCode = statusCode;
    this.headers = headers;
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    this.resumed += 1;
  }
}

class MockClientRequest extends EventEmitter {
  options: ElectronClientRequestOptionsLike;
  headers = new Map<string, string>();
  chunks: Buffer[] = [];
  aborted = false;
  ended = false;
  onEnd?: () => void;

  constructor(options: ElectronClientRequestOptionsLike) {
    super();
    this.options = options;
  }

  setHeader(name: string, value: string) {
    this.headers.set(name.toLowerCase(), value);
  }

  write(chunk: Buffer | Uint8Array) {
    this.chunks.push(Buffer.from(chunk));
  }

  end() {
    this.ended = true;
    this.onEnd?.();
  }

  abort() {
    this.aborted = true;
  }
}

function createMockElectronNet() {
  let nextWebReqId = 1;
  let beforeSendListener: Parameters<ElectronSessionLike['webRequest']['onBeforeSendHeaders']>[0] | null = null;
  let headersReceivedListener: Parameters<ElectronSessionLike['webRequest']['onHeadersReceived']>[0] | null = null;
  let completedListener: Parameters<ElectronSessionLike['webRequest']['onCompleted']>[0] | null = null;
  let errorOccurredListener: Parameters<ElectronSessionLike['webRequest']['onErrorOccurred']>[0] | null = null;

  const hookRegisterCounts = {
    onBeforeSendHeaders: 0,
    onHeadersReceived: 0,
    onCompleted: 0,
    onErrorOccurred: 0
  };

  const session: ElectronSessionLike = {
    webRequest: {
      onBeforeSendHeaders(listener) {
        hookRegisterCounts.onBeforeSendHeaders += 1;
        beforeSendListener = listener;
      },
      onHeadersReceived(listener) {
        hookRegisterCounts.onHeadersReceived += 1;
        headersReceivedListener = listener;
      },
      onCompleted(listener) {
        hookRegisterCounts.onCompleted += 1;
        completedListener = listener;
      },
      onErrorOccurred(listener) {
        hookRegisterCounts.onErrorOccurred += 1;
        errorOccurredListener = listener;
      }
    }
  };

  const requests: MockClientRequest[] = [];
  const handlers: Array<(req: MockClientRequest, helpers: {
    simulateWebRequest(responseHeaders?: Record<string, string | string[]>): {
      id: number;
      sentHeaders: Record<string, string | string[]>;
      complete(): void;
      fail(): void;
    };
  }) => void> = [];

  const deps: ElectronNetDeps = {
    getSession: () => session,
    request: (options) => {
      const req = new MockClientRequest(options);
      requests.push(req);
      const handler = handlers.shift();
      req.onEnd = () => {
        handler?.(req, {
          simulateWebRequest(responseHeaders) {
            const id = nextWebReqId++;
            const rawReqHeaders: Record<string, string | string[]> = {};
            for (const [k, v] of req.headers.entries()) {
              rawReqHeaders[k] = v;
            }
            let sentHeaders: Record<string, string | string[]> = rawReqHeaders;
            beforeSendListener?.({ id, requestHeaders: rawReqHeaders }, (res) => {
              if (res.requestHeaders) sentHeaders = res.requestHeaders;
            });
            if (responseHeaders) {
              headersReceivedListener?.({ id, responseHeaders }, () => {});
            }
            return {
              id,
              sentHeaders,
              complete: () => completedListener?.({ id }),
              fail: () => errorOccurredListener?.({ id })
            };
          }
        });
      };
      return req;
    }
  };

  return {
    deps,
    requests,
    hookRegisterCounts,
    nextRequest(fn: (typeof handlers)[number]) {
      handlers.push(fn);
    }
  };
}

describe('createElectronNetFetch', () => {
  it('为显式 Referer 设置 referrerPolicy: unsafe-url，未传 Referer 时省略该字段', async () => {
    const mock = createMockElectronNet();
    const netFetch = createElectronNetFetch(mock.deps);

    mock.nextRequest((req) => {
      expect(req.options.referrerPolicy).toBe('unsafe-url');
      expect(req.headers.get('referer')).toBe('https://music.163.com/');
      const res = new MockIncomingMessage(200, { 'content-type': 'audio/mpeg' });
      req.emit('response', res);
      res.emit('data', Buffer.from('ok'));
      res.emit('end');
    });
    const r1 = await netFetch('http://m702.music.126.net/song.mp3', {
      headers: { Referer: 'https://music.163.com/' }
    });
    expect(await r1.text()).toBe('ok');

    mock.nextRequest((req) => {
      expect(req.options.referrerPolicy).toBeUndefined();
      const res = new MockIncomingMessage(200, { 'content-type': 'text/plain' });
      req.emit('response', res);
      res.emit('data', Buffer.from('plain'));
      res.emit('end');
    });
    const r2 = await netFetch('http://example.com/plain');
    expect(await r2.text()).toBe('plain');
  });

  it('redirect: manual 捕获并发 302 的 Location 与多条 Set-Cookie，剥离内部头并忽略 abort 后的错误', async () => {
    const mock = createMockElectronNet();
    const netFetch = createElectronNetFetch(mock.deps);
    const pending: Array<{
      id: number;
      req: MockClientRequest;
      wr: ReturnType<Parameters<Parameters<typeof mock.nextRequest>[0]>[1]['simulateWebRequest']>;
    }> = [];

    for (const id of [1, 2]) {
      mock.nextRequest((req, helpers) => {
        const wr = helpers.simulateWebRequest({
          'Set-Cookie': [`p_skey=key_${id}; Path=/`, `uin=${id}; Path=/`]
        });
        expect(wr.sentHeaders['x-qianli-internal-req-id']).toBeUndefined();
        pending.push({ id, req, wr });
      });
    }

    const p1 = netFetch('https://ssl.ptlogin2.graph.qq.com/check_sig?id=1', { redirect: 'manual' });
    const p2 = netFetch('https://ssl.ptlogin2.graph.qq.com/check_sig?id=2', { redirect: 'manual' });

    await vi.waitFor(() => {
      expect(pending).toHaveLength(2);
    });

    // 乱序完成两个并发重定向，验证不会串号
    for (const entry of [pending[1], pending[0]]) {
      entry.req.emit('redirect', 302, 'GET', `https://graph.qq.com/after?id=${entry.id}`, {
        location: `/after?id=${entry.id}`
      });
      // 模拟 Chromium 在 req.abort() 后紧接着派发 Redirect was cancelled
      entry.req.emit('error', new Error('Redirect was cancelled'));
      entry.wr.complete();
      expect(entry.req.aborted).toBe(true);
    }

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe(302);
    expect(r1.headers.get('location')).toBe('/after?id=1');
    expect(r1.headers.getSetCookie()).toEqual(['p_skey=key_1; Path=/', 'uin=1; Path=/']);
    expect(r2.status).toBe(302);
    expect(r2.headers.get('location')).toBe('/after?id=2');
    expect(r2.headers.getSetCookie()).toEqual(['p_skey=key_2; Path=/', 'uin=2; Path=/']);
  });

  it('redirect: follow 不注入内部头并更新 response.url', async () => {
    const mock = createMockElectronNet();
    const netFetch = createElectronNetFetch(mock.deps);

    mock.nextRequest((req) => {
      expect(req.headers.has('x-qianli-internal-req-id')).toBe(false);
      req.emit('redirect', 302, 'GET', 'https://example.com/final', { location: '/final' });
      const res = new MockIncomingMessage(200, { 'content-type': 'text/plain' });
      req.emit('response', res);
      res.emit('data', Buffer.from('done'));
      res.emit('end');
    });

    const response = await netFetch('https://example.com/start', { redirect: 'follow' });
    expect(response.url).toBe('https://example.com/final');
    expect(await response.text()).toBe('done');
  });

  it.each(['error', 'aborted'] as const)('流传输途中触发 %s 时报错而不是正常结束', async (event) => {
    const mock = createMockElectronNet();
    const netFetch = createElectronNetFetch(mock.deps);

    mock.nextRequest((req) => {
      const res = new MockIncomingMessage(200, { 'content-type': 'audio/mpeg' });
      req.emit('response', res);
      res.emit('data', Buffer.from('PARTIAL'));
      if (event === 'error') {
        res.emit('error', new Error('net::ERR_CONTENT_LENGTH_MISMATCH'));
      } else {
        res.emit('aborted');
      }
    });

    const response = await netFetch('http://cdn.example/song.mp3');
    await expect(response.text()).rejects.toThrow(
      event === 'error' ? 'net::ERR_CONTENT_LENGTH_MISMATCH' : 'Upstream response aborted'
    );
  });

  it('正确传播预取消、响应前取消、流传输中取消以及 body.cancel()', async () => {
    const mock = createMockElectronNet();
    const netFetch = createElectronNetFetch(mock.deps);

    // 预取消：根本不发起请求
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(netFetch('https://example.com/a', { signal: preAborted.signal })).rejects.toMatchObject({
      name: 'AbortError'
    });
    expect(mock.requests).toHaveLength(0);

    // 响应前取消
    const beforeRes = new AbortController();
    mock.nextRequest((req) => {
      beforeRes.abort();
      expect(req.aborted).toBe(true);
    });
    await expect(netFetch('https://example.com/b', { signal: beforeRes.signal })).rejects.toMatchObject({
      name: 'AbortError'
    });

    // 流传输中取消
    const midStream = new AbortController();
    mock.nextRequest((req) => {
      const res = new MockIncomingMessage(200, { 'content-type': 'audio/mpeg' });
      req.emit('response', res);
      res.emit('data', Buffer.from('FIRST'));
    });
    const rMid = await netFetch('https://example.com/c', { signal: midStream.signal });
    const reader = rMid.body!.getReader();
    expect(Buffer.from((await reader.read()).value!).toString()).toBe('FIRST');
    midStream.abort();
    await expect(reader.read()).rejects.toMatchObject({ name: 'AbortError' });
    expect(mock.requests[1].aborted).toBe(true);

    // body.cancel()
    mock.nextRequest((req) => {
      const res = new MockIncomingMessage(200, { 'content-type': 'audio/mpeg' });
      req.emit('response', res);
    });
    const rCancel = await netFetch('https://example.com/d');
    await rCancel.body!.cancel();
    expect(mock.requests[2].aborted).toBe(true);
  });

  it('POST 支持 URLSearchParams、string、Request，HEAD 与 204 返回空响应体', async () => {
    const mock = createMockElectronNet();
    const netFetch = createElectronNetFetch(mock.deps);

    // URLSearchParams
    mock.nextRequest((req) => {
      expect(req.options.method).toBe('POST');
      expect(req.headers.get('content-type')).toBe('application/x-www-form-urlencoded;charset=UTF-8');
      expect(req.headers.get('cookie')).toBe('a=1');
      expect(req.headers.get('origin')).toBe('https://y.qq.com');
      expect(req.headers.get('referer')).toBe('https://y.qq.com/');
      expect(Buffer.concat(req.chunks).toString()).toBe('params=abc');
      const res = new MockIncomingMessage(200);
      req.emit('response', res);
      res.emit('data', Buffer.from('form-ok'));
      res.emit('end');
    });
    const rForm = await netFetch('https://interfacepc.music.163.com/eapi/test', {
      method: 'POST',
      headers: { Cookie: 'a=1', Origin: 'https://y.qq.com', Referer: 'https://y.qq.com/' },
      body: new URLSearchParams({ params: 'abc' })
    });
    expect(await rForm.text()).toBe('form-ok');

    // string
    mock.nextRequest((req) => {
      expect(req.headers.get('content-type')).toBe('text/plain;charset=UTF-8');
      expect(Buffer.concat(req.chunks).toString()).toBe('hello');
      const res = new MockIncomingMessage(204);
      req.emit('response', res);
      res.emit('end');
    });
    const rStr = await netFetch('https://example.com/str', { method: 'POST', body: 'hello' });
    expect(rStr.status).toBe(204);
    expect(await rStr.text()).toBe('');

    // Request 对象
    mock.nextRequest((req) => {
      expect(req.headers.get('content-type')).toBe('application/json');
      expect(Buffer.concat(req.chunks).toString()).toBe('{"ok":true}');
      const res = new MockIncomingMessage(200);
      req.emit('response', res);
      res.emit('data', Buffer.from('req-ok'));
      res.emit('end');
    });
    const reqObj = new Request('https://example.com/req', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ok: true })
    });
    expect(await (await netFetch(reqObj)).text()).toBe('req-ok');

    // HEAD
    mock.nextRequest((req) => {
      expect(req.options.method).toBe('HEAD');
      const res = new MockIncomingMessage(200, { 'content-length': '123' });
      req.emit('response', res);
      res.emit('end');
    });
    const rHead = await netFetch('https://example.com/head', { method: 'HEAD' });
    expect(rHead.status).toBe(200);
    expect(rHead.headers.get('content-length')).toBe('123');
    expect(await rHead.text()).toBe('');
  });

  it('在同一 session 上多次创建适配器只注册一次 webRequest 钩子', async () => {
    const mock = createMockElectronNet();
    const f1 = createElectronNetFetch(mock.deps);
    const f2 = createElectronNetFetch(mock.deps);

    for (const fn of [f1, f2]) {
      mock.nextRequest((req) => {
        const res = new MockIncomingMessage(200);
        req.emit('response', res);
        res.emit('end');
      });
      await fn('https://example.com/once');
    }

    expect(mock.hookRegisterCounts).toEqual({
      onBeforeSendHeaders: 1,
      onHeadersReceived: 1,
      onCompleted: 1,
      onErrorOccurred: 1
    });
  });
});
