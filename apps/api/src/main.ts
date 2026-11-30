import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { assertProductionApiEnv, loadApiEnv } from '@study-agent/config';
import { configureJsonBody } from './common/http-body';
import { trustedProxies } from './infrastructure/trusted-proxy';
import { configureProxyKeepAlive } from './infrastructure/http-keep-alive';

async function bootstrap() {
  const env = loadApiEnv();
  assertProductionApiEnv(env);
  const port = env.API_PORT ?? env.PORT;
  const proxy = trustedProxies(process.env.STUDY_TRUST_PROXY);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    cors: { origin: (process.env.CORS_ORIGINS ?? 'http://localhost:3000,http://127.0.0.1:3000').split(','), credentials: true },
  });
  app.getHttpAdapter().getInstance().set('trust proxy', proxy);

  configureJsonBody(app);
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();
  await app.listen(port, env.API_HOST);
  configureProxyKeepAlive(app.getHttpServer());
}

void bootstrap();
