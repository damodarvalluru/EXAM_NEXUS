import 'reflect-metadata';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ERROR_CODES } from '@examnexus/shared';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { cspNonceDirective, ensureCspNonce, type RequestWithContext } from './common/middleware/request-context.middleware';
import { PrismaService } from './database/prisma.service';
import { ApiRequestLogMiddleware } from './modules/integrations/api-request-log.middleware';

async function bootstrap(): Promise<void> {
  // rawBody keeps the exact bytes needed to verify HMAC-signed webhooks.
  // Body parsing is registered explicitly below so the Super Admin/inbound
  // limits are not capped by Express's 100 KiB default and so CORS runs
  // before any parser error response.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    bodyParser: false,
  });
  const config = app.get(ConfigService);
  const production = config.get<string>('app.environment') === 'production';
  if (config.get<boolean>('app.trustProxy')) {
    app.set('trust proxy', 1);
  }

  // CORS is registered first so even payload/parser errors carry the headers
  // the browser needs to surface the real status instead of "Failed to fetch".
  const corsOrigins = config.getOrThrow<string[]>('app.corsOrigins');
  const isDevelopmentOrigin = (origin: string): boolean =>
    !production && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin);
  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => {
      if (!origin || corsOrigins.includes(origin) || (origin && isDevelopmentOrigin(origin))) {
        callback(null, true);
        return;
      }
      // Do not turn a disallowed origin into a 500. Omitting CORS headers lets
      // the browser block cross-origin callers while same-origin Vercel proxy
      // requests continue to work normally.
      callback(null, false);
    },
    credentials: true,
  });

  const requestLogger = new ApiRequestLogMiddleware(app.get(PrismaService));
  app.use((req: Request, res: Response, next: NextFunction) =>
    requestLogger.use(req as RequestWithContext, res, next),
  );

  // The nonce must exist before helmet sends CSP headers. RequestContextMiddleware
  // reuses this value later in the Nest middleware pipeline.
  app.use((req: Request, res: Response, next: NextFunction) => {
    ensureCspNonce(req as RequestWithContext, res);
    next();
  });
  app.use(
    helmet({
      // Development keeps the previous behaviour (Swagger inline scripts work).
      // Production uses a per-request nonce for scripts and styles.
      contentSecurityPolicy: production
        ? {
            useDefaults: true,
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'", cspNonceDirective],
              styleSrc: ["'self'", cspNonceDirective],
              imgSrc: ["'self'", 'data:', 'https:'],
              connectSrc: ["'self'"],
              objectSrc: ["'none'"],
              baseUri: ["'self'"],
              frameAncestors: ["'none'"],
            },
          }
        : false,
      referrerPolicy: { policy: 'no-referrer' },
    }),
  );
  app.use(cookieParser());

  // Registration documents travel as base64 inside JSON, so the parser limit
  // must match the API/reverse-proxy contract (25 MB) rather than the 100 KiB
  // Express default that caused 413 responses on real uploads.
  const bodyLimit = config.get<string>('app.jsonBodyLimit') ?? '25mb';
  app.useBodyParser('json', { limit: bodyLimit });
  app.useBodyParser('urlencoded', { limit: bodyLimit, extended: true });

  // Body-parser failures happen before Nest's exception filter, which would
  // otherwise report an oversized upload as a generic 500. Map them to the
  // same JSON envelope the web client already understands.
  type BodyParserError = Error & { type?: string; status?: number; statusCode?: number };
  app.use((error: BodyParserError, _request: Request, response: Response, next: NextFunction) => {
    const status = error.status ?? error.statusCode;
    const tooLarge = error.type === 'entity.too.large' || status === 413;
    const malformed = error.type === 'entity.parse.failed';
    if (!tooLarge && !malformed) {
      next(error);
      return;
    }
    response.status(tooLarge ? 413 : 400).json({
      success: false,
      error: {
        code: tooLarge ? 'PAYLOAD_TOO_LARGE' : ERROR_CODES.VALIDATION_ERROR,
        message: tooLarge
          ? 'The request is too large. Reduce the upload size and try again.'
          : 'The request body is not valid JSON.',
      },
      meta: { requestId: '', timestamp: new Date().toISOString() },
    });
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.setGlobalPrefix('api', { exclude: ['health/live', 'health/ready'] });

  const swaggerConfig = new DocumentBuilder()
    .setTitle('ExamNexus API')
    .setDescription('Enterprise multi-tenant examination platform — REST API v1')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swaggerConfig));

  const port = config.getOrThrow<number>('app.port');
  await app.listen(port, '0.0.0.0');
  // eslint-disable-next-line no-console
  console.log(`ExamNexus API listening on http://localhost:${port}/api/v1`);
}

void bootstrap();
