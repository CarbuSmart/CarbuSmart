import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { createRemoteJWKSet, jwtVerify, JWTPayload } from 'jose'

/**
 * Gestion des accès : Keycloak (OpenID Connect). La plateforme est ouverte aux clients, pas au monde :
 * - aucun compte en libre inscription (realm sans "registration"), comptes créés par Routalis ;
 * - chaque requête porte un jeton signé par Keycloak, vérifié ici avec les clés publiques du realm ;
 * - l'entreprise du client vient du jeton (claim entreprise_id), jamais d'un paramètre envoyé par le navigateur.
 */
export const ROLES = ['conducteur', 'gestionnaire', 'charge_clientele', 'admin'] as const
export type Role = (typeof ROLES)[number]

export type Utilisateur = {
  id: string
  nom: string
  roles: Role[]
  entrepriseId: number | null
}

export const PUBLIC = 'carbusmart:public'
export const Public = () => SetMetadata(PUBLIC, true)
export const ROLES_REQUIS = 'carbusmart:roles'
export const Roles = (...r: Role[]) => SetMetadata(ROLES_REQUIS, r)
export const User = createParamDecorator((_: unknown, ctx: ExecutionContext): Utilisateur => ctx.switchToHttp().getRequest().utilisateur)

export type Verificateur = (jeton: string) => Promise<JWTPayload>

export function verificateurKeycloak(): Verificateur {
  const issuer = process.env.KEYCLOAK_ISSUER // ex. https://auth.carbulis.duckdns.org/realms/carbusmart
  const client = process.env.KEYCLOAK_CLIENT_ID ?? 'carbusmart-web'
  if (!issuer) {
    return async () => { throw new UnauthorizedException('Authentification non configurée (KEYCLOAK_ISSUER)') }
  }
  const jwks = createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`))
  return async jeton => {
    const { payload } = await jwtVerify(jeton, jwks, { issuer })
    const aud = ([] as unknown[]).concat(payload.aud ?? [])
    if (payload.azp !== client && !aud.includes(client)) throw new UnauthorizedException('Jeton émis pour une autre application')
    return payload
  }
}

export function versUtilisateur(p: JWTPayload): Utilisateur {
  const brut = (p as any).realm_access?.roles ?? []
  const roles = ROLES.filter(r => brut.includes(r))
  const e = Number((p as any).entreprise_id)
  return {
    id: String(p.sub),
    nom: String((p as any).preferred_username ?? p.sub),
    roles,
    entrepriseId: Number.isInteger(e) && e > 0 ? e : null,
  }
}

@Injectable()
export class GardeAcces implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly verifier: Verificateur) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const cibles = [ctx.getHandler(), ctx.getClass()]
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, cibles)) return true
    const req = ctx.switchToHttp().getRequest()
    const entete = String(req.headers.authorization ?? '')
    if (!entete.startsWith('Bearer ')) throw new UnauthorizedException('Connexion requise')
    let u: Utilisateur
    try {
      u = versUtilisateur(await this.verifier(entete.slice(7)))
    } catch {
      throw new UnauthorizedException('Jeton invalide ou expiré')
    }
    if (!u.roles.length) throw new ForbiddenException("Compte sans rôle CarbuSmart : contactez Routalis")
    const requis = this.reflector.getAllAndOverride<Role[]>(ROLES_REQUIS, cibles)
    if (requis?.length && !requis.some(r => u.roles.includes(r)) && !u.roles.includes('admin')) {
      throw new ForbiddenException('Accès réservé à : ' + requis.join(', '))
    }
    req.utilisateur = u
    return true
  }
}

/** Entreprise dont l'utilisateur peut voir les données (cloisonnement par entreprise_id). */
export function entrepriseAutorisee(u: Utilisateur, demandee?: unknown): number {
  const d = Number(demandee)
  const equipeRoutalis = u.roles.includes('charge_clientele') || u.roles.includes('admin')
  if (equipeRoutalis && Number.isInteger(d) && d > 0) return d
  if (u.entrepriseId) return u.entrepriseId
  throw new ForbiddenException('Aucune entreprise associée à ce compte')
}
