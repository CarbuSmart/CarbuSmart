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

/** Instant de référence : maintenant, ou DATE_REFERENCE pour la démonstration sur l'extrait de janvier 2026. */
export function instantReference(): string {
  return process.env.DATE_REFERENCE ?? new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Paris' }).slice(0, 16)
}
