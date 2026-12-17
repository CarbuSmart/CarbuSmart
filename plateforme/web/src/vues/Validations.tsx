import { useEffect, useState } from 'react'
import { api, aRole, Utilisateur } from '../api'
import { dateMaj } from '../format'

export type Action = {
  source: 'agent' | 'workflow'; id: string; runId: string; toolCallId?: string; etape?: string | string[]
  proposition: { titre?: string; contenu?: string; typeAlerte?: string; entrepriseId?: number | null; raison?: string }; depuis?: string
}

const ORIGINE: Record<string, string> = {
  rapportHebdo: 'Rapport hebdomadaire', surveillanceCollecte: 'Incident de collecte',
  superviseur: 'Assistant', agentAccompagnement: 'Agent d’accompagnement', agentUnique: 'Assistant',
}

/** Écran de validation (Human-in-the-Loop) : rien ne part vers un client sans décision explicite d'une personne. */
export function CarteAction({ a, onDecide }: { a: Action; onDecide: (a: Action, approuve: boolean, contenu: string, motif: string) => Promise<void> }) {
  const [contenu, setContenu] = useState(a.proposition.contenu ?? '')
  const [motif, setMotif] = useState('')
  const [encours, setEncours] = useState(false)
  const id = `${a.runId}-${a.toolCallId ?? ''}`
  const agir = async (ok: boolean) => { setEncours(true); try { await onDecide(a, ok, contenu, motif) } finally { setEncours(false) } }
  return (
    <article className="val" aria-labelledby={`t-${id}`}>
      <span className="badges"><span className="bd info">{ORIGINE[a.id] ?? a.id}</span>{a.proposition.typeAlerte && <span className="bd old">{a.proposition.typeAlerte}</span>}
        {a.proposition.entrepriseId ? <span className="bd info">Entreprise n° {a.proposition.entrepriseId}</span> : <span className="bd info">Interne Routalis</span>}</span>
      <h3 id={`t-${id}`} style={{ margin: '10px 0 4px' }}>{a.proposition.titre ?? 'Action proposée'}</h3>
      {a.depuis && <p className="small muted" style={{ margin: 0 }}>Proposée le {dateMaj(a.depuis)}</p>}
      <div className="field" style={{ marginTop: 10 }}><label htmlFor={`c-${id}`}>Contenu (modifiable avant validation)</label>
        <textarea className="inp" id={`c-${id}`} value={contenu} onChange={e => setContenu(e.target.value)} /></div>
      <div className="field" style={{ marginTop: 10 }}><label htmlFor={`m-${id}`}>Motif en cas de rejet (facultatif)</label>
        <input className="inp" id={`m-${id}`} value={motif} onChange={e => setMotif(e.target.value)} /></div>
      <div className="acts">
        <button className="btn p" type="button" disabled={encours || !contenu.trim()} onClick={() => agir(true)}>Valider et publier</button>
        <button className="btn s" type="button" disabled={encours} onClick={() => agir(false)}>Rejeter</button>
      </div>
    </article>
  )
}

export function VueValidations({ u }: { u: Utilisateur }) {
  const [actions, setActions] = useState<Action[] | null>(null)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [entreprises, setEntreprises] = useState<{ id: number; nom: string }[]>([])
  const equipe = aRole(u, 'charge_clientele')

  const charger = () => api<{ actions: Action[] }>('/validations').then(r => setActions(r.actions)).catch(e => { setErr(e.message); setActions([]) })
  useEffect(() => { charger(); if (equipe) api('/entreprises').then(setEntreprises).catch(() => {}) }, [])

  const decider = async (a: Action, approuve: boolean, contenu: string, motif: string) => {
    setErr('')
    try {
      const r = await api('/validations/decision', {
        source: a.source, id: a.id, runId: a.runId, toolCallId: a.toolCallId, etape: a.etape, approuve,
        contenuModifie: approuve && contenu !== a.proposition.contenu ? contenu : undefined, motif: motif || undefined,
      })
      setMsg(approuve ? (r.alertePubliee ? `Validé et publié (alerte n° ${r.alertePubliee}).` : 'Validé.') : 'Rejeté : rien n’a été envoyé.')
      charger()
    } catch (e: any) { setErr(e.message) }
  }

  const lancerRapport = async (entrepriseId: number) => {
    setMsg('Rapport en préparation…')
    try { await api('/workflows/rapport-hebdo', { entrepriseId }); setMsg('Brouillon de rapport prêt : il attend votre validation ci-dessous.'); charger() }
    catch (e: any) { setErr(e.message); setMsg('') }
  }

  return (
    <section className="v" aria-labelledby="h-pro">
      <div className="top">
        <div><h1 id="h-pro">Actions à valider</h1>
          <p className="muted" style={{ margin: '8px 0 0' }}>Brouillons d’alertes et de rapports préparés par les agents. Rien ne part sans votre validation.{!equipe && ' Vous ne voyez que ceux de votre entreprise.'}</p></div>
        <span className="stamp">{actions ? `${actions.length} en attente` : 'Chargement…'}</span>
      </div>
      <div className="pgrid2">
        {equipe && (
          <div className="panel"><h2>Entreprises suivies</h2><p className="small muted" style={{ margin: '6px 0 12px' }}>Préparer le rapport hebdomadaire d’un client.</p>
            <ul className="cl">{entreprises.map(e => <li key={e.id}><button type="button" onClick={() => lancerRapport(e.id)}><b>{e.nom}</b><br /><span className="small">Préparer le rapport de la semaine</span></button></li>)}</ul></div>)}
        <div className="panel" style={equipe ? undefined : { gridColumn: '1/-1' }}>
          <p className="log" aria-live="polite">{msg}</p>
          {err && <p className="etat err" role="alert">{err}</p>}
          {actions?.length === 0 && <p className="muted">Aucune action en attente.</p>}
          {actions?.map(a => <CarteAction key={`${a.runId}-${a.toolCallId ?? ''}`} a={a} onDecide={decider} />)}
        </div>
      </div>
    </section>
  )
}
