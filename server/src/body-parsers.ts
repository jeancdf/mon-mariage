import type { INestApplication } from '@nestjs/common';

type Parser = (options?: Record<string, unknown>) => never;
const { json, urlencoded } = require('express') as { json: Parser; urlencoded: Parser };

/**
 * Registers the body parsers. The app must be created with `bodyParser: false`: Nest skips its own
 * JSON parser as soon as any middleware named jsonParser exists, which left every route but the
 * larger ones below with no parsed body. MCP calls, civil room photos and idea photos accept up to 1 MB; every
 * other route keeps the 100 kb default. A body read by the first matching parser is not read again.
 */
export function registerBodyParsers(app: INestApplication): void {
  app.use('/api/mcp', json({ limit: '1mb' }));
  app.use('/api/civil/rooms', json({ limit: '1mb' }));
  app.use('/api/ideas', json({ limit: '1mb' }));
  app.use(json());
  app.use(urlencoded({ extended: true }));
}
