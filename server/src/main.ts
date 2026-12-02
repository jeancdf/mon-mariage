import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { registerBodyParsers } from './body-parsers';
import { DatabaseErrorFilter } from './database-error.filter';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  const config = app.get(ConfigService);
  const clientOrigin = config.get<string>('CLIENT_ORIGIN', 'http://localhost:4201');
  const port = Number(config.get<string>('PORT', '3000'));
  const trustProxy = Number(config.get<string>('TRUST_PROXY', '1'));

  app.setGlobalPrefix('api');
  app.getHttpAdapter().getInstance().set('trust proxy', Number.isFinite(trustProxy) ? trustProxy : 1);
  app.useGlobalFilters(new DatabaseErrorFilter());

  registerBodyParsers(app);

  app.enableCors({
    origin: clientOrigin,
    credentials: true,
  });

  await app.listen(port);
}

void bootstrap();
