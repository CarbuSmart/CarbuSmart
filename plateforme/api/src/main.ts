import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { creerModule } from './app'
import { configurerSecurite } from './securite'

async function demarrer() {
  if (process.env.NODE_ENV === 'production' && !process.env.KEYCLOAK_ISSUER) throw new Error('KEYCLOAK_ISSUER obligatoire en production')
  const app = await NestFactory.create(creerModule(), { logger: ['error', 'warn', 'log'] })
  app.setGlobalPrefix('api')
  configurerSecurite(app)
  app.enableShutdownHooks()
  await app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0')
}

demarrer()
