import { ProviderError } from './provider.interface';

export function retryDeadline(value?: string | null): number {
  const now = Date.now();
  const until = value && /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value ?? '');
  return Number.isFinite(until) && until > now ? until : now + 30000;
}

// 同一次取流的所有音质和备用接口共享上限。
export class StreamBudget {
  readonly signal: AbortSignal;
  private readonly deadline = Date.now() + 30000;
  private remaining = 16;

  constructor(private readonly provider: 'netease' | 'qq', signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(30000);
    this.signal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  next(): number {
    const ms = this.deadline - Date.now();
    if (ms <= 0 || this.remaining-- <= 0) throw new ProviderError('NETWORK_ERROR', '取流超时或尝试次数过多', this.provider);
    this.signal.throwIfAborted();
    return ms;
  }
}
