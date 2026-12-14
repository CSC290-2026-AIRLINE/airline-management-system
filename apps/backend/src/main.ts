import cookieParser from 'cookie-parser'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { ConfigService } from '@nestjs/config'
import { AppModule } from './app.module'
import { APP_ORIGINS } from './auth/auth.constants'
import type { EnvConfig } from './config/env.validation'

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ['error', 'warn'],
    // Keeps the raw request bytes on req.rawBody: Stripe signs the raw body, so the payments webhook verifies that.
    rawBody: true,
  })
  const configService = app.get(ConfigService<EnvConfig, true>)

  // Behind a reverse proxy, req.ip is the client's address only when the proxy is trusted (the integration rate limit).
  const trustProxy = configService.get('TRUST_PROXY', { infer: true })
  if (trustProxy !== undefined) app.set('trust proxy', trustProxy)

  app.setGlobalPrefix('/api')
  app.use(cookieParser())
  app.enableCors({
    origin: Object.keys(APP_ORIGINS),
    credentials: true,
  })
  await app.listen(configService.get('PORT', { infer: true }))
}

void bootstrap()
