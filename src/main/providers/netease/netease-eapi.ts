import { createCipheriv, createHash, randomInt } from 'node:crypto';

export function encryptEapi(apiPath: string, payload: Record<string, unknown>): string {
  const json = JSON.stringify(payload);
  const digest = createHash('md5').update('nobody' + apiPath + 'use' + json + 'md5forencrypt').digest('hex');
  const cipher = createCipheriv('aes-128-ecb', 'e82ckenh8dichen8', null);
  const data = [apiPath, json, digest].join('-36cd479b6b5-');
  return Buffer.concat([cipher.update(data), cipher.final()]).toString('hex').toUpperCase();
}

export async function postNeteaseEapi(apiPath: string, payload: Record<string, unknown>, cookie: string,
  options: { fetchImpl?: typeof fetch; deviceId?: string; signal?: AbortSignal } = {}) {
  const header: Record<string, string> = {
    os: 'pc', appver: '3.1.6.203415', osver: 'Microsoft-Windows-10-64bit', channel: 'netease',
    __csrf: '', requestId: Date.now() + '_' + randomInt(1000, 10000), deviceId: options.deviceId ?? ''
  };
  for (const part of cookie.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (['MUSIC_U', 'MUSIC_A', 'NMTID', '__csrf', 'deviceId'].includes(key)) header[key] = rest.join('=');
  }
  const params = encryptEapi(apiPath, { ...payload, header });
  const response = await (options.fetchImpl ?? fetch)(
    'https://interfacepc.music.163.com' + apiPath.replace('/api/', '/eapi/'), {
      method: 'POST', redirect: 'manual', signal: AbortSignal.any([AbortSignal.timeout(10000), ...(options.signal ? [options.signal] : [])]),
      headers: { Cookie: Object.entries(header).map(([k, v]) => k + '=' + v).join('; '),
        'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://music.163.com/' },
      body: new URLSearchParams({ params })
    });
  if (!response.ok) throw { status: response.status, headers: response.headers };
  return await response.json() as { code?: number; data?: Record<string, unknown>[] };
}
