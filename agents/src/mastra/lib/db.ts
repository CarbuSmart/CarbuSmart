import pg from 'pg'

/** Connexion en lecture seule (rôle reader_datacarbu) : seule porte des agents vers la base. */
export const lecture = new pg.Pool({
  connectionString: process.env.READER_DATABASE_URL,
  max: 5,
  statement_timeout: 5000,
})

/**
 * Connexion du SQL libre (outil requete-sql) : rôle agent_sql_datacarbu, sans aucune table client (migration 07).
 * Séparée de `lecture` : même si un filtre applicatif est contourné, la base refuse (correction SEC-01).
 */
export const sqlLibre = process.env.AGENT_SQL_DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.AGENT_SQL_DATABASE_URL, max: 3, statement_timeout: 5000 })
  : null

/** Connexion du schéma mastra (rôle mastra_datacarbu) : traces d'outils et coûts. */
export const traces = new pg.Pool({ connectionString: process.env.MASTRA_DATABASE_URL, max: 3 })

export const LIMITE_LIGNES = 200

/** Tables qui contiennent des données d'un client : jamais via le SQL libre (cloisonnement INV-5). */
const TABLES_CLIENT = ['flotte', 'entreprise', 'alerte_client', 'station_inconnue', 'journal_collecte']
const INTERDITS = /\b(insert|update|delete|merge|drop|alter|create|grant|revoke|truncate|copy|call|do|vacuum|analyze|lock|listen|notify|set|reset|prepare|execute|refresh|comment|security|into)\b/i
/** Fonctions système interdites (préfixes : pg_read_file, lo_import, dblink_connect, set_config…). */
const FONCTIONS_INTERDITES = /\b(pg_sleep|pg_read|pg_ls|pg_stat_file|pg_terminate|pg_cancel|lo_|dblink|set_config|current_setting|query_to_xml|table_to_xml|xpath)\w*/i
/** Identifiants échappés (U&"…", UESCAPE) : ils masquent un nom de table ou de fonction (SEC-01). */
const ECHAPPEMENTS = /\bu&|\buescape\b/i

export class RequeteRefusee extends Error {}

/** Vérifie qu'une requête est un unique SELECT (ou WITH … SELECT) sur des tables publiques. */
export function verifierSelect(sql: string): string {
  const propre = sql
    .replace(/--.*$/gm, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim()
    .replace(/;\s*$/, '')
  if (propre.includes(';')) throw new RequeteRefusee('Une seule requête à la fois.')
  if (!/^(select|with)\b/i.test(propre)) throw new RequeteRefusee('Seules les requêtes SELECT sont autorisées.')
  const horsChaines = propre.replace(/'(?:[^']|'')*'/g, "''")
  if (ECHAPPEMENTS.test(horsChaines)) throw new RequeteRefusee('Identifiants échappés interdits : écrivez les noms en clair.')
  if (INTERDITS.test(horsChaines)) throw new RequeteRefusee('Mot-clé interdit dans une requête de lecture.')
  if (FONCTIONS_INTERDITES.test(horsChaines)) throw new RequeteRefusee('Fonction système interdite.')
  if (/\$\w*\$/.test(propre)) throw new RequeteRefusee('Chaînes entre dollars interdites.')
  for (const t of TABLES_CLIENT) {
    if (new RegExp(`\\b${t}\\b`, 'i').test(horsChaines)) {
      throw new RequeteRefusee(`La table ${t} contient des données client : utilisez l'outil dédié.`)
    }
  }
  return propre
}

/** Exécute un SELECT vérifié, dans une transaction en lecture seule, avec un nombre de lignes plafonné. */
export async function selectLimite(sql: string, params: unknown[] = [], limite = LIMITE_LIGNES) {
  const propre = verifierSelect(sql)
  const n = Math.min(Math.max(1, limite), LIMITE_LIGNES)
  if (!sqlLibre) throw new RequeteRefusee('SQL libre désactivé : AGENT_SQL_DATABASE_URL non configurée.')
  const client = await sqlLibre.connect()
  try {
    await client.query('BEGIN READ ONLY')
    await client.query("SET LOCAL statement_timeout = '5s'")
    const r = await client.query(`SELECT * FROM (${propre}) AS requete_agent LIMIT ${n + 1}`, params)
    await client.query('COMMIT')
    return { lignes: r.rows.slice(0, n), tronque: r.rows.length > n, colonnes: r.fields.map(f => f.name) }
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

/** Requête interne des outils (SQL écrit par nous, paramétré) : même rôle lecture seule. */
export async function lire<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await lecture.query(sql, params)
  return r.rows as T[]
}
