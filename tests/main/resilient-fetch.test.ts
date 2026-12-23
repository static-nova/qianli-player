import { expect, it, vi } from 'vitest';
import { createResilientFetch } from '@main/system/resilient-fetch';

const url = 'https://example.com/rpc';

it.each([407, 0])('replays consumed POST once after proxy failure %i', async status => {
  const primaryFetch = vi.fn<typeof fetch>(async input => {
    expect(await (input as Request).text()).toBe('payload');
    if (!status) throw new TypeError('disconnected');
    return new Response('proxy', { status });
  });
  const directFetch = vi.fn<typeof fetch>(async input => {
    const request = input as Request;
    expect(request.redirect).toBe('manual');
    expect(request.headers.get('x-test')).toBe('yes');
    return new Response(await request.text());
  });
  const request = createResilientFetch({ primaryFetch, directFetch });
  const result = await request(url, { method: 'POST', headers: { 'X-Test': 'yes' }, body: 'payload', redirect: 'manual' });
  expect(await result.text()).toBe('payload');
  expect(primaryFetch).toHaveBeenCalledOnce();
  expect(directFetch).toHaveBeenCalledOnce();
});

it.each([200, 403, 404, 429, 500])('does not retry status %i', async status => {
  const directFetch = vi.fn<typeof fetch>();
  const request = createResilientFetch({ primaryFetch: async () => new Response(null, { status }), directFetch });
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
