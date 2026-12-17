import { Injectable, OnModuleDestroy } from '@nestjs/common'
import { Pool } from 'pg'

/**
 * Accès base de l'API : rôle app_datacarbu (lecture + écriture limitée à alerte_client et flotte).
 * L'interface web ne se connecte jamais à la base : elle passe toujours par cette API (INV-4).
 */
@Injectable()
export class Db implements OnModuleDestroy {
  readonly pool = new Pool({
    connectionString: process.env.APP_DATABASE_URL,
    max: Number(process.env.DB_POOL_MAX ?? 10),
    statement_timeout: 8000,
    application_name: 'carbusmart-api',
  })

  async lire<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.pool.query(sql, params)).rows as T[]
  }

  async onModuleDestroy() {
    await this.pool.end()
  }
}

export const CARBURANTS = ['Gazole', 'SP95', 'E85', 'GPLc', 'E10', 'SP98'] as const
export type Carburant = (typeof CARBURANTS)[number]
export const ID_CARBURANT: Record<Carburant, number> = { Gazole: 1, SP95: 2, E85: 3, GPLc: 4, E10: 5, SP98: 6 }

function formaterInstantParis(d: Date): string {
  return d.toLocaleString('sv-SE', { timeZone: 'Europe/Paris' }).slice(0, 16)
}

/** Instant de référence : DATE_REFERENCE, sinon dernier SUCCES de journal_collecte, sinon horloge courante. */
export async function instantReference(db?: Pick<Db, 'lire'>): Promise<string> {
  if (process.env.DATE_REFERENCE) return process.env.DATE_REFERENCE
  if (db) {
    try {
      const rows = await db.lire<{ instant: Date | string | null }>(
        `SELECT COALESCE(fin, debut) AS instant
         FROM journal_collecte
         WHERE statut = 'SUCCES'
         ORDER BY debut DESC
         LIMIT 1`,
      )
      const val = rows[0]?.instant
      if (val) {
        const d = val instanceof Date ? val : new Date(val)
        if (!Number.isNaN(d.getTime())) return formaterInstantParis(d)
      }
    } catch {
      // Repli propre si journal_collecte est absente ou la base indisponible
    }
  }
  return formaterInstantParis(new Date())
}
