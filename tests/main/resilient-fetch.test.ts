import { expect, it, vi } from 'vitest';
import { createResilientFetch } from '@main/system/resilient-fetch';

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
