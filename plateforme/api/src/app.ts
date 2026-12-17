import { Controller, Get, Module } from '@nestjs/common'
import { APP_GUARD, Reflector } from '@nestjs/core'
import { ServeStaticModule } from '@nestjs/serve-static'
import { join } from 'node:path'
import { AnalyseController, AnalyseService } from './analyse'
import { AssistantController, Mastra } from './assistant'
import { GardeAcces, Public, User, Utilisateur, verificateurKeycloak, Verificateur } from './auth'
import { Db, instantReference } from './db'
import { Geocodeur, StationsController, StationsService } from './stations'

@Controller()
export class SanteController {
  constructor(private readonly db: Db) {}

  @Public()
  @Get('sante')
  async sante() {
    await this.db.lire('SELECT 1')
    return { ok: true }
  }

  /** Configuration publique de l'interface (aucun secret : client OIDC public avec PKCE). */
  @Public()
  @Get('config')
  async config() {
    return {
      keycloakUrl: process.env.KEYCLOAK_PUBLIC_URL ?? process.env.KEYCLOAK_ISSUER?.replace(/\/realms\/.*$/, ''),
      realm: process.env.KEYCLOAK_REALM ?? 'carbusmart',
      clientId: process.env.KEYCLOAK_CLIENT_ID ?? 'carbusmart-web',
      instant: await instantReference(this.db),
    }
  }

  @Get('moi')
  moi(@User() u: Utilisateur) {
    return u
  }
}

export function creerModule(verifier: Verificateur = verificateurKeycloak()) {
  const web = process.env.WEB_DIST ?? join(__dirname, '..', '..', 'web')
  @Module({
    imports: process.env.WEB_DIST === 'aucun' ? [] : [ServeStaticModule.forRoot({ rootPath: web, exclude: ['/api/{*chemin}'] })],
    controllers: [SanteController, StationsController, AnalyseController, AssistantController],
    providers: [
      Db, Geocodeur, StationsService, AnalyseService, Mastra,
      { provide: APP_GUARD, useFactory: (r: Reflector) => new GardeAcces(r, verifier), inject: [Reflector] },
    ],
  })
  class AppModule {}
  return AppModule
}
