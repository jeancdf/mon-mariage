import { Injectable } from '@nestjs/common';
import { SlidingWindowLimiter } from './mcp-rate-limiter';

/** Shared limiter instances: one per MCP token (minute + burst) and two for authentication failures. */
@Injectable()
export class McpRateLimitService {
  readonly perToken = new SlidingWindowLimiter(60, 60_000);
  readonly burst = new SlidingWindowLimiter(20, 1_000);
  readonly failuresPerIp = new SlidingWindowLimiter(10, 60_000);
  readonly failuresGlobal = new SlidingWindowLimiter(60, 60_000);
}
