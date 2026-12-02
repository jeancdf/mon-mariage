import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);
  const clientOrigin = config.get<string>('CLIENT_ORIGIN', 'http://localhost:4201');
  const port = Number(config.get<string>('PORT', '3000'));

  app.setGlobalPrefix('api');
  app.getHttpAdapter().getInstance().set('trust proxy', 1);

  // MCP calls may carry more than Nest's default 100 kb; every other route keeps the default limit.
  // Registered before app.listen() so Nest's own parser sees the body as already parsed on this path.
  const { json } = require('express') as { json: (options: { limit: string }) => never };
  app.use('/api/mcp', json({ limit: '1mb' }));

  app.enableCors({
    origin: clientOrigin,
    credentials: true,
  });

  await app.listen(port);
}

void bootstrap();
