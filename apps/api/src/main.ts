import './observability/instrument'; // debe cargarse antes que el resto (Sentry / OpenTelemetry)
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { assertSafeConfig } from './security/secrets';
import { observability } from './observability/instrument';

async function bootstrap() {
  assertSafeConfig(); // en producción, no arranca con secretos de ejemplo
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  const doc = new DocumentBuilder().setTitle('Voist API').setVersion('1').addBearerAuth().build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, doc));
  app.enableShutdownHooks();
  process.once('SIGTERM', () => void observability.shutdown());
  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
