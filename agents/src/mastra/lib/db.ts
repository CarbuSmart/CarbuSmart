import pg from 'pg'

export const LIMITE_LIGNES = 10

const TABLES_CLIENT = ['flotte', 'entreprise', 'alerte_client', 'station_inconnue', 'journal_collecte']
const INTERDITS = /\b(insert|update|delete|merge|drop|alter|create|grant|revoke|truncate|copy|call|do|vacuum|analyze|lock|listen|notify|set|reset|prepare|execute|refresh|comment|security|pg_sleep|pg_read|dblink|lo_)\b/i

export class RequeteRefusee extends Error {}

/** Normalise postgresql+psycopg:// en postgresql:// et ignore les chaînes vides. */
export function normaliserUrlPg(url: string | undefined | null): string | null {
  const brut = (url ?? '').trim()
  if (!brut) return null
  return brut.replace(/^postgres(?:ql)?\+psycopg:\/\//i, 'postgresql://')
}

export function estBaseConfiguree(): boolean {
  return Boolean(normaliserUrlPg(process.env.READER_DATABASE_URL))
}

/** Masque toute URL de connexion ou mot de passe avant journalisation. */
export function nettoyerErreurPg(err: unknown): { code?: string; message: string } {
  const code = (err as any)?.code ? String((err as any).code) : undefined
  const raw = String((err as Error)?.message ?? err ?? 'Erreur PostgreSQL inconnue')
  const message = raw
    .replace(/postgres(?:ql)?(?:\+\w+)?:\/\/[^\s'"]+/gi, 'postgresql://***')
    .replace(/(password|pwd)\s*=\s*[^\s;]+/gi, '$1=***')
  return { ...(code ? { code } : {}), message }
}

export function messageErreurPg(err: unknown): string {
  const { code, message } = nettoyerErreurPg(err)
  if (code === '42P01') return 'Table analytique absente dans la base PostgreSQL (42P01).'
  if (code === '42703') return 'Colonne inexistante dans la requête SQL (42703).'
  if (code === '42601') return 'Syntaxe SQL invalide (42601).'
  if (code === '42501') return 'Droits insuffisants sur la base PostgreSQL (42501).'
  if (code === '57014' || /timeout|timed out/i.test(message)) {
    return 'Délai de requête PostgreSQL dépassé (57014).'
  }
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ETIMEDOUT' || /connect/i.test(message)) {
    return 'Base PostgreSQL injoignable pour le moment.'
  }
  return 'Erreur lors de la lecture dans la base PostgreSQL.'
}

let poolCache: { url: string; pool: pg.Pool } | null = null

/** Initialise paresseusement le pool PostgreSQL en lecture seule sans bloquer le démarrage. */
export function obtenirPoolLecture(): pg.Pool | null {
  const url = normaliserUrlPg(process.env.READER_DATABASE_URL)
  if (!url) return null
  if (poolCache && poolCache.url === url) return poolCache.pool

  if (poolCache) {
    poolCache.pool.end().catch(() => {})
  }

  const pool = new pg.Pool({
    connectionString: url,
    max: 5,
    connectionTimeoutMillis: 4000,
    statement_timeout: 5000,
    query_timeout: 6000,
  })
  pool.on('error', err => {
    const info = nettoyerErreurPg(err)
    console.error('[pg:pool]', info.code ?? 'ERR', info.message)
  })
  poolCache = { url, pool }
  return pool
}

/** Vérifie qu'une requête est un unique SELECT (ou WITH … SELECT) sur des tables publiques. */
export function verifierSelect(sql: string): string {
  const propre = sql
    .replace(/--.*$/gm, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim()
    .replace(/;\s*$/, '')
  if (propre.includes(';')) throw new RequeteRefusee('Une seule requête à la fois.')
  if (/\$\$|\bu&"/i.test(propre)) throw new RequeteRefusee('Syntaxe SQL non autorisée.')
  if (!/^(select|with)\b/i.test(propre)) throw new RequeteRefusee('Seules les requêtes SELECT sont autorisées.')
  if (INTERDITS.test(propre.replace(/'(?:[^']|'')*'/g, "''"))) {
    throw new RequeteRefusee('Mot-clé interdit dans une requête de lecture.')
  }
  for (const t of TABLES_CLIENT) {
    if (new RegExp(`\\b${t}\\b`, 'i').test(propre)) {
      throw new RequeteRefusee(`La table ${t} contient des données client et n'est pas accessible.`)
    }
  }
  return propre
}

/** Exécute un SELECT vérifié dans une transaction en lecture seule avec LIMIT forcé. */
export async function selectLimite(sql: string, params: unknown[] = [], limite = 5) {
  const pool = obtenirPoolLecture()
  if (!pool) throw new Error('READER_DATABASE_URL non configurée.')
  const propre = verifierSelect(sql)
  const n = Math.min(Math.max(1, limite), LIMITE_LIGNES)
  const client = await pool.connect()
  try {
    await client.query('BEGIN READ ONLY')
    await client.query("SET LOCAL statement_timeout = '5s'")
    const r = await client.query(`SELECT * FROM (${propre}) AS requete_agent LIMIT ${n + 1}`, params)
    await client.query('COMMIT')
    return {
      lignes: r.rows.slice(0, n),
      tronque: r.rows.length > n,
      colonnes: r.fields.map(f => f.name),
    }
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

/** Requête interne paramétrée en lecture seule. */
export async function lire<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const pool = obtenirPoolLecture()
  if (!pool) throw new Error('READER_DATABASE_URL non configurée.')
  const client = await pool.connect()
  try {
    await client.query('BEGIN READ ONLY')
    await client.query("SET LOCAL statement_timeout = '5s'")
    const r = await client.query(sql, params)
    await client.query('COMMIT')
    return r.rows as T[]
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}
