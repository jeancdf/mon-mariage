export interface LimitResult { allowed: boolean; retryAfterSeconds: number; remaining: number }

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();
  private lastCleanup = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  hit(key: string, cost = 1): LimitResult {
    const count = this.normalizeCost(cost);
    const now = this.now();
    this.cleanup(now);
    const recent = this.recent(key, now);
    if (recent.length + count > this.limit) return this.denied(recent, now);
    for (let i = 0; i < count; i += 1) recent.push(now);
    this.hits.set(key, recent);
    return { allowed: true, retryAfterSeconds: 0, remaining: this.limit - recent.length };
  }

  peek(key: string, cost = 1): LimitResult {
    const count = this.normalizeCost(cost);
    const now = this.now();
    const recent = this.recent(key, now);
    if (recent.length + count > this.limit) return this.denied(recent, now);
    return { allowed: true, retryAfterSeconds: 0, remaining: this.limit - recent.length };
  }

  private normalizeCost(cost: number): number {
    return Number.isFinite(cost) ? Math.max(1, Math.trunc(cost)) : 1;
  }

  private recent(key: string, now: number): number[] {
    return (this.hits.get(key) ?? []).filter(time => time > now - this.windowMs);
  }

  private denied(recent: number[], now: number): LimitResult {
    const retryMs = recent.length > 0 ? recent[0] + this.windowMs - now : this.windowMs;
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryMs / 1000)), remaining: 0 };
  }

  private cleanup(now: number): void {
    if (now - this.lastCleanup < this.windowMs) return;
    this.lastCleanup = now;
    for (const [key, times] of this.hits) {
      if (!times.some(time => time > now - this.windowMs)) this.hits.delete(key);
    }
  }
}
