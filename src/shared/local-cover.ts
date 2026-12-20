/** 持久化记录中的旧代理端口和封面摘要均不可复用。 */
export function restoredLocalCoverUrl(id: string, port?: number): string {
  if (!port || !Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{24}$/.test(id)) {
    return '';
  }
  return `http://127.0.0.1:${port}/cover/${id}`;
}
