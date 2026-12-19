/**
 * 키(IP)별 토큰 버킷. 초당 refillPerSec개씩 차고 최대 burst개까지 모인다.
 * 메모리에만 두고, 오래 안 쓴 키는 정리한다.
 */
export class RateLimiter {
  readonly #buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    readonly refillPerSec: number,
    readonly burst: number,
  ) {}

  take(key: string, now = Date.now()): boolean {
    const b = this.#buckets.get(key) ?? { tokens: this.burst, at: now };
    b.tokens = Math.min(this.burst, b.tokens + ((now - b.at) / 1000) * this.refillPerSec);
    b.at = now;
    const allowed = b.tokens >= 1;
    if (allowed) b.tokens -= 1;
    this.#buckets.set(key, b);
    if (this.#buckets.size > 10_000) this.#sweep(now);
    return allowed;
  }

  #sweep(now: number): void {
    for (const [key, b] of this.#buckets) if (now - b.at > 60_000) this.#buckets.delete(key);
  }
}

/** IP별 동시 연결 수 */
export class ConnectionCounter {
  readonly #counts = new Map<string, number>();

  constructor(readonly max: number) {}

  acquire(key: string): boolean {
    const n = this.#counts.get(key) ?? 0;
    if (n >= this.max) return false;
    this.#counts.set(key, n + 1);
    return true;
  }

  release(key: string): void {
    const n = (this.#counts.get(key) ?? 1) - 1;
    if (n <= 0) this.#counts.delete(key);
    else this.#counts.set(key, n);
  }
}

/** 프록시(Railway) 뒤에서는 X-Forwarded-For의 첫 주소가 실제 클라이언트다 */
export function clientIp(headers: Record<string, string | string[] | undefined>, address: string): string {
  const forwarded = headers['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
  return first || address;
}
