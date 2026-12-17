import { BadGatewayException, Body, ConflictException, Controller, ForbiddenException, Get, Injectable, Post } from '@nestjs/common'
import { createHmac } from 'node:crypto'
import { z } from 'zod'
import { Role, Roles, User, Utilisateur } from './auth'
import { Db, instantReference } from './db'
import { valider } from './stations'

/** Pseudonymise l'identifiant Keycloak avant tout envoi ou persistance côté Mastra (RGPD). */
export function pseudonymiserUtilisateur(id: string): string {
  const sel = process.env.PSEUDONYM_SALT ?? process.env.MASTRA_API_TOKEN ?? 'carbusmart-pseudo'
  return 'usr_' + createHmac('sha256', sel).update(id).digest('hex').slice(0, 16)
}

export function rolePrincipal(roles: readonly Role[]): Role {
  if (roles.includes('admin')) return 'admin'
  if (roles.includes('charge_clientele')) return 'charge_clientele'
  if (roles.includes('gestionnaire')) return 'gestionnaire'
  return 'conducteur'
}

/**
 * Pont vers le serveur Mastra (réseau interne Coolify, jamais exposé) :
 * l'API ajoute le jeton de service et l'identité vérifiée par Keycloak ; le navigateur ne parle jamais à Mastra.
 * C'est ici, et seulement ici, qu'une action validée par un humain est écrite en base (alerte_client).
 */
@Injectable()
export class Mastra {
  async appeler(chemin: string, u: Utilisateur, corps?: unknown, methode = 'POST') {
    const base = process.env.MASTRA_URL ?? 'http://carbusmart-agents:4111'
    let r: Response
    try {
      r = await fetch(base + chemin, {
        method: methode,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${process.env.MASTRA_API_TOKEN ?? ''}`,
          'x-carbusmart-utilisateur': pseudonymiserUtilisateur(u.id), // identifiant pseudonymisé, jamais le sub Keycloak brut
          'x-carbusmart-entreprise': String(u.entrepriseId ?? ''),
          'x-carbusmart-role': rolePrincipal(u.roles),
        },
        body: corps === undefined ? undefined : JSON.stringify(corps),
        signal: AbortSignal.timeout(Number(process.env.MASTRA_TIMEOUT_MS ?? 90000)),
      })
    } catch {
      throw new BadGatewayException("L'assistant est indisponible pour le moment")
    }
    const json: any = await r.json().catch(() => ({}))
    if (!r.ok) throw new BadGatewayException(json.erreur ?? "L'assistant a renvoyé une erreur")
    return json
  }
}

const ChatZ = z.object({ message: z.string().trim().min(1).max(2000), threadId: z.string().max(100).optional() })
const DecisionZ = z.object({
  source: z.enum(['agent', 'workflow']),
  id: z.string().max(60),
  runId: z.string().max(100),
  toolCallId: z.string().max(100).optional(),
  etape: z.union([z.string(), z.array(z.string())]).optional(),
  approuve: z.boolean(),
  contenuModifie: z.string().max(5000).optional(),
  motif: z.string().max(500).optional(),
})

const equipe = (u: Utilisateur) => u.roles.includes('charge_clientele') || u.roles.includes('admin')
const decisionsEnCours = new Set<string>()

@Controller()
export class AssistantController {
  constructor(private readonly mastra: Mastra, private readonly db: Db) {}

  @Post('assistant/chat')
  chat(@User() u: Utilisateur, @Body() b: unknown) {
    const { message, threadId } = valider(ChatZ, b)
    const pseudo = pseudonymiserUtilisateur(u.id)
    return this.mastra.appeler('/carbusmart/chat', u, { message, mode: 'multi', threadId: threadId ? `${pseudo}-${threadId}` : `${pseudo}-defaut` })
  }

  /** Écran de validation : un client ne voit que les actions de son entreprise, l'équipe Routalis voit tout. */
  @Get('validations')
  @Roles('gestionnaire', 'charge_clientele')
  async validations(@User() u: Utilisateur) {
    const { actions } = await this.mastra.appeler('/carbusmart/validations', u, undefined, 'GET')
    const visibles = (actions as any[]).filter(a => equipe(u) || (a.proposition?.entrepriseId != null && a.proposition.entrepriseId === u.entrepriseId))
    return { actions: visibles }
  }

  @Post('validations/decision')
  @Roles('gestionnaire', 'charge_clientele')
  async decision(@User() u: Utilisateur, @Body() b: unknown) {
    const d = valider(DecisionZ, b)
    const cle = `${d.runId}:${d.toolCallId ?? ''}:${d.id}`
    if (decisionsEnCours.has(cle)) {
      throw new ConflictException('Décision déjà en cours de traitement pour cette action')
    }
    decisionsEnCours.add(cle)
    try {
      const { actions } = await this.mastra.appeler('/carbusmart/validations', u, undefined, 'GET')
      const action = (actions as any[]).find(a => a.runId === d.runId && a.id === d.id && (!d.toolCallId || a.toolCallId === d.toolCallId))
      if (!action) throw new ForbiddenException('Action introuvable ou déjà traitée')
      if (!equipe(u) && action.proposition?.entrepriseId !== u.entrepriseId) throw new ForbiddenException('Action d’une autre entreprise')

      if (d.approuve) {
        const existante = await this.db.lire<{ id_alerte: number }>(
          `SELECT id_alerte::int FROM alerte_client WHERE run_id_mastra = $1 LIMIT 1`,
          [d.runId],
        ).catch(() => [])
        if (existante.length) throw new ConflictException('Cette action a déjà été validée et publiée')
      }

      const r = await this.mastra.appeler('/carbusmart/validations/decision', u, { ...d, validePar: u.nom })
      let publiee: number | null = null
      if (d.approuve && r.publication) {
        const p = r.publication
        const rows = await this.db.lire<{ id_alerte: number }>(
          `INSERT INTO alerte_client (entreprise_id, type_alerte, titre, contenu, run_id_mastra, valide_par)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (run_id_mastra) WHERE run_id_mastra IS NOT NULL DO NOTHING
           RETURNING id_alerte::int`,
          [p.entrepriseId ?? null, ['alerte', 'rapport', 'incident'].includes(p.typeAlerte) ? p.typeAlerte : 'alerte',
           String(p.titre).slice(0, 200), d.contenuModifie ?? p.contenu, d.runId, u.nom])
        if (!rows.length) throw new ConflictException('Cette action a déjà été validée et publiée')
        publiee = rows[0].id_alerte
      }
      return { ok: r.ok !== false, approuve: d.approuve, alertePubliee: publiee }
    } finally {
      decisionsEnCours.delete(cle)
    }
  }

  @Post('workflows/rapport-hebdo')
  @Roles('charge_clientele')
  async rapport(@User() u: Utilisateur, @Body() b: unknown) {
    const defautSemaineFin = (await instantReference(this.db)).slice(0, 10)
    const { entrepriseId, semaineFin } = valider(z.object({
      entrepriseId: z.number().int().positive(),
      semaineFin: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(defautSemaineFin),
    }), b)
    return this.mastra.appeler('/carbusmart/workflows/rapportHebdo/demarrer', u, { entrepriseId, semaineFin })
  }
}
