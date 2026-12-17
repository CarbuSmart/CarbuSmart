import { createHash } from 'node:crypto'
import type { INestApplication } from '@nestjs/common'

/**
 * Durcissement HTTP (recette sécurité, décembre 2026) : en-têtes de sécurité et limitation du nombre de requêtes.
 * Branché dans main.ts et dans les tests, pour que ce qui est testé soit ce qui tourne en production.
 */

/** Origine du serveur Keycloak (connexion OIDC) : seule origine extérieure autorisée pour les scripts de connexion. */
function origineKeycloak(): string {
  const url = process.env.KEYCLOAK_PUBLIC_URL ?? process.env.KEYCLOAK_ISSUER
  try { return url ? new URL(url).origin : '' } catch { return '' }
}

export function politiqueContenu(): string {
  const kc = origineKeycloak()
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data:",
    `connect-src 'self'${kc ? ' ' + kc : ''}`,
    `frame-src ${kc || "'none'"}`,
    `form-action 'self'${kc ? ' ' + kc : ''}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join('; ')
}

export function entetesSecurite(_req: any, res: any, next: () => void) {
  res.setHeader('Content-Security-Policy', politiqueContenu())
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=(), payment=()')
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  next()
}

type Regle = { nom: string; fenetreMs: number; max: number; filtre: (req: any) => boolean }

/** Plafonds par défaut, réglables par variables d'environnement. */
export function regles(): Regle[] {
  const n = (v: string | undefined, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d)
  return [
    // L'assistant appelle un modèle de langage payant : plafond serré par utilisateur
    { nom: 'assistant-minute', fenetreMs: 60_000, max: n(process.env.LIMITE_ASSISTANT_MINUTE, 6), filtre: r => r.path === '/api/assistant/chat' },
    { nom: 'assistant-jour', fenetreMs: 86_400_000, max: n(process.env.LIMITE_ASSISTANT_JOUR, 60), filtre: r => r.path === '/api/assistant/chat' },
    // Le reste de l'API
    { nom: 'api', fenetreMs: 60_000, max: n(process.env.LIMITE_API_MINUTE, 120), filtre: r => String(r.path).startsWith('/api/') && r.path !== '/api/sante' },
  ]
}

/** Clé de comptage : l'utilisateur (empreinte de son jeton) s'il est connecté, sinon son adresse IP. */
function cle(req: any): string {
  const a = String(req.headers?.authorization ?? '')
  return a.startsWith('Bearer ') ? 'u:' + createHash('sha256').update(a.slice(7)).digest('hex').slice(0, 32) : 'ip:' + (req.ip ?? 'inconnue')
}

/** Limitation en mémoire (fenêtre fixe). Suffisant pour une seule instance de l'API ; à passer sur Redis si on en lance plusieurs. */
export function limiteur(liste: Regle[] = regles()) {
  const compteurs = new Map<string, { debut: number; n: number }>()
  setInterval(() => {
    const t = Date.now()
    for (const [k, v] of compteurs) if (t - v.debut > 86_400_000) compteurs.delete(k)
  }, 600_000).unref()
  return (req: any, res: any, next: () => void) => {
    const t = Date.now()
    for (const r of liste) {
      if (!r.filtre(req)) continue
      const k = `${r.nom}|${cle(req)}`
      const c = compteurs.get(k)
      if (!c || t - c.debut >= r.fenetreMs) { compteurs.set(k, { debut: t, n: 1 }); continue }
      c.n++
      if (c.n > r.max) {
        const reste = Math.ceil((r.fenetreMs - (t - c.debut)) / 1000)
        res.setHeader('Retry-After', String(reste))
        res.statusCode = 429
        res.setHeader('content-type', 'application/json; charset=utf-8')
        return res.end(JSON.stringify({ statusCode: 429, message: r.nom.startsWith('assistant')
          ? `Trop de questions à l'assistant : réessayez dans ${reste} s.`
          : `Trop de requêtes : réessayez dans ${reste} s.` }))
      }
    }
    next()
  }
}

export function configurerSecurite(app: INestApplication, liste?: Regle[]) {
  const http = app.getHttpAdapter().getInstance()
  http.disable?.('x-powered-by')
  http.set?.('trust proxy', 1)
  app.use(entetesSecurite)
  app.use(limiteur(liste))
}
