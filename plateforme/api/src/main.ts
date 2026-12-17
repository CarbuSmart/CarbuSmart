import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { creerModule } from './app'

async function demarrer() {
  if (process.env.NODE_ENV === 'production' && !process.env.KEYCLOAK_ISSUER) throw new Error('KEYCLOAK_ISSUER obligatoire en production')
  const app = await NestFactory.create(creerModule(), { logger: ['error', 'warn', 'log'] })
  app.setGlobalPrefix('api')
  const http = app.getHttpAdapter().getInstance()
  http.disable('x-powered-by')
  http.set('trust proxy', 1)
  app.use((_req: any, res: any, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
    res.setHeader('X-Frame-Options', 'DENY')
    next()
  })
  app.enableShutdownHooks()
  await app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0')
}

demarrer()
