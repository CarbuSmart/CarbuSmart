import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifierSelect, RequeteRefusee, selectLimite, sqlLibre } from '../src/mastra/lib/db'

/** Recette sécurité (OWASP A01/A03) : tentatives de contournement de l'outil requete-sql des agents. */
const ATTAQUES = [
  `select * from U&"fl\\006Ftte"`,                         // SEC-01 : identifiant échappé
  `select * from u&"entr\\0065prise" uescape '\\'`,
  `select set_config('statement_timeout','0',true)`,       // SEC-02 : lever la limite de temps
  `select set_config('role','reader_datacarbu',true)`,     // changer de rôle
  `select current_setting('data_directory')`,
  `select pg_read_file('/etc/passwd')`,
  `select pg_ls_dir('.')`,
  `select lo_import('/etc/passwd')`,
  `select dblink_connect('host=attaquant')`,
  `select query_to_xml('select * from flotte', true, true, '')`,
  `select $$x$$`,
  `select * into nouvelle from prix`,
  `select 1; drop table prix`,
  `select 1 /* ; */ ; delete from prix`,
  `with x as (delete from prix returning *) select * from x`,
  `SeLeCt * FrOm "flotte"`,
  `select * from public.alerte_client`,
]

test('le filtre refuse toutes les tentatives de contournement connues', () => {
  for (const a of ATTAQUES) assert.throws(() => verifierSelect(a), RequeteRefusee, a)
})

test('les requêtes légitimes passent toujours', () => {
  for (const q of [`select carburant, count(*) from v_dernier_prix group by 1`,
                   `with j as (select date_maj::date d, avg(prix_carburant) m from prix group by 1) select * from j order by d`,
                   `select nom_commune from commune where nom_commune = 'Toulon'`,
                   `select 'set' as mot, 'flotte' as texte`]) {
    assert.doesNotThrow(() => verifierSelect(q), q)
  }
})

test('défense en profondeur : même sans filtre, le rôle du SQL libre ne lit aucune table client', async () => {
  assert.ok(sqlLibre, 'AGENT_SQL_DATABASE_URL doit être définie pour ce test')
  for (const t of ['flotte', 'entreprise', 'alerte_client', 'station_inconnue', 'journal_collecte']) {
    await assert.rejects(sqlLibre!.query(`SELECT * FROM ${t} LIMIT 1`), /permission denied/, t)
  }
  await assert.rejects(sqlLibre!.query(`SELECT * FROM U&"fl\\006Ftte"`), /permission denied/)
  await assert.rejects(sqlLibre!.query(`UPDATE prix SET prix_carburant = 0 WHERE false`), /read-only|permission denied/)
})

test('le SQL libre fonctionne sur les données publiques', async () => {
  const r = await selectLimite(`select count(*)::int n from v_dernier_prix`)
  assert.ok(r.lignes[0].n > 0)
})
