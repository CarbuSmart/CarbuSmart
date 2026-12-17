// Serveur de développement : jetons factices à la place de Keycloak. Refuse de démarrer en production.
import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { creerModule } from '../src/app'

if (process.env.NODE_ENV === 'production') throw new Error('serveur-dev interdit en production')
const JETONS: Record<string, any> = {
  conducteur: { sub: 'u-cond', preferred_username: 'lucas', realm_access: { roles: ['conducteur'] }, entreprise_id: 1 },
  gestionnaire1: { sub: 'u-g1', preferred_username: 'sarah', realm_access: { roles: ['gestionnaire'] }, entreprise_id: 1 },
  adam: { sub: 'u-cc', preferred_username: 'adam', realm_access: { roles: ['charge_clientele'] } },
}
NestFactory.create(creerModule(async j => { if (!JETONS[j]) throw new Error('jeton'); return JETONS[j] })).then(app => {
  app.setGlobalPrefix('api')
  return app.listen(3000)
})
