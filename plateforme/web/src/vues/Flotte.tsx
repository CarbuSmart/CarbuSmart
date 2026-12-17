import { FormEvent, useEffect, useState } from 'react'
import { api, aRole, Utilisateur } from '../api'
import { CARBURANTS, Carburant, dateMaj, entier, jourCourt, prix } from '../format'

type Jour = { date: string; prix: number }
type Prevision = { dateCalcul: string | null; modeleRetenu: string | null; maeRetenu: number | null; maeNaive: number | null; jours: { date: string; prix: number; bas: number; haut: number }[] }

/** Graphique historique + prévision J+7 avec sa marge d'erreur, et tableau équivalent pour les lecteurs d'écran. */
export function Graphique({ histo, prev }: { histo: Jour[]; prev: Prevision | null }) {
  const W = 760, H = 300, m = { g: 56, d: 16, h: 16, b: 34 }
  const tous = [...histo.map(j => j.prix), ...(prev?.jours.flatMap(j => [j.bas, j.haut]) ?? [])]
  if (!histo.length) return <p className="muted">Pas de relevé sur la période.</p>
  const min = Math.min(...tous) - 0.005, max = Math.max(...tous) + 0.005
  const dates = [...histo.map(j => j.date), ...(prev?.jours.map(j => j.date) ?? [])]
  const x = (i: number) => m.g + (i / Math.max(1, dates.length - 1)) * (W - m.g - m.d)
  const y = (p: number) => m.h + (1 - (p - min) / (max - min)) * (H - m.h - m.b)
  const n = histo.length
  const ligne = histo.map((j, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(j.prix).toFixed(1)}`).join('')
  const pj = prev?.jours ?? []
  const bande = pj.length ? `M${x(n - 1)},${y(histo[n - 1].prix)}` + pj.map((j, i) => `L${x(n + i)},${y(j.haut)}`).join('') + [...pj].reverse().map((j, i) => `L${x(n + pj.length - 1 - i)},${y(j.bas)}`).join('') + 'Z' : ''
  const lprev = pj.length ? `M${x(n - 1)},${y(histo[n - 1].prix)}` + pj.map((j, i) => `L${x(n + i)},${y(j.prix)}`).join('') : ''
  const graduations = [0, 1, 2, 3].map(k => min + ((max - min) * k) / 3)
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} id="chart" role="img" aria-label={`Prix moyen jour par jour, de ${prix(histo[0].prix)} à ${prix(histo[n - 1].prix)} €/L${pj.length ? `, prévision à 7 jours : ${prix(pj.at(-1)!.prix)} €/L` : ''}`}>
        {graduations.map(g => <g key={g}><line x1={m.g} x2={W - m.d} y1={y(g)} y2={y(g)} stroke="var(--line)" /><text x={m.g - 8} y={y(g) + 5} textAnchor="end" fontSize="13" fill="var(--ink2)">{prix(g)}</text></g>)}
        {[0, Math.floor(n / 2), n - 1, dates.length - 1].filter((v, i, a) => a.indexOf(v) === i).map(i => <text key={i} x={x(i)} y={H - 10} textAnchor="middle" fontSize="13" fill="var(--ink2)">{jourCourt(dates[i])}</text>)}
        {bande && <path d={bande} fill="var(--accfill)" opacity=".18" />}
        <path d={ligne} fill="none" stroke="var(--ink)" strokeWidth="2.5" />
        {lprev && <path d={lprev} fill="none" stroke="var(--acc)" strokeWidth="2.5" strokeDasharray="6 5" />}
      </svg>
      <details className="hid"><summary>Voir les valeurs en tableau</summary>
        <table className="hours"><thead><tr><th scope="col" style={{ textAlign: 'left' }}>Jour</th><th scope="col" style={{ textAlign: 'right' }}>Prix moyen (€/L)</th></tr></thead><tbody>
          {histo.map(j => <tr key={j.date}><td>{jourCourt(j.date)}</td><td style={{ textAlign: 'right' }}>{prix(j.prix)}</td></tr>)}
          {pj.map(j => <tr key={j.date}><td>{jourCourt(j.date)} (prévision)</td><td style={{ textAlign: 'right' }}>{prix(j.prix)} ({prix(j.bas)} à {prix(j.haut)})</td></tr>)}
        </tbody></table></details>
    </>
  )
}

export function VueFlotte({ u, entreprise }: { u: Utilisateur; entreprise?: number }) {
  const [flotte, setFlotte] = useState<any>(null)
  const [dep, setDep] = useState('83')
  const [carburant, setCarburant] = useState<Carburant>('Gazole')
  const [histo, setHisto] = useState<Jour[]>([])
  const [prev, setPrev] = useState<Prevision | null>(null)
  const [sim, setSim] = useState({ vehicules: 42, litresParVehicule: 1800, partAutoroute: 28, objectifAutoroute: 5 })
  const [res, setRes] = useState<any>(null)
  const [err, setErr] = useState('')
  const gestion = aRole(u, 'gestionnaire', 'charge_clientele')

  useEffect(() => {
    if (!gestion) return
    api(`/flotte${entreprise ? `?entreprise=${entreprise}` : ''}`).then(f => {
      setFlotte(f)
      if (f.trouve) {
        setDep(f.departement); setCarburant(f.carburant)
        setSim(s => ({ ...s, vehicules: f.vehicules, litresParVehicule: Math.round(f.litresAnnuels / f.vehicules), partAutoroute: Math.round(f.partAutoroute) }))
      }
    }).catch(e => setErr(e.message))
  }, [entreprise])
  useEffect(() => {
    api(`/prix/historique?departement=${dep}&carburant=${carburant}&jours=45`).then(h => setHisto(h.jours)).catch(e => setErr(e.message))
    api(`/previsions?departement=${dep}&carburant=${carburant}`).then(setPrev).catch(() => setPrev(null))
  }, [dep, carburant])

  const simuler = async (e?: FormEvent) => {
    e?.preventDefault()
    try { setRes(await api('/simulateur', { ...sim, departement: dep, carburant })); setErr('') } catch (x: any) { setErr(x.message); setRes(null) }
  }
  useEffect(() => { simuler() }, [dep, carburant, flotte])

  const premier = histo[0]?.prix, dernier = histo.at(-1)?.prix
  const variation = premier && dernier ? (dernier - premier) * 100 : null
  const fin = prev?.jours.at(-1)

  return (
    <section className="v" aria-labelledby="h-fl">
      <div className="top">
        <div><h1 id="h-fl">{variation == null ? `Prix du ${carburant}` : `Le ${carburant} a ${variation >= 0 ? 'pris' : 'perdu'} ${Math.abs(variation).toFixed(1).replace('.', ',')} c€/L en ${histo.length} jours`}</h1>
          <p className="muted" style={{ margin: '8px 0 0' }}>{flotte?.nom ? `Cockpit flotte · ${flotte.nom}` : 'Prix moyens des stations du département'}</p></div>
        <span className="stamp">Département {dep}</span>
      </div>
      {err && <p className="etat err" role="alert">{err}</p>}
      <div className="kpis">
        <div className="kpi"><span className="small muted">Prix moyen actuel</span><b>{prix(dernier)}</b><span className="small">€/L</span></div>
        <div className="kpi"><span className="small muted">Prévision à 7 jours</span><b>{prix(fin?.prix)}</b><span className="small">{fin ? `entre ${prix(fin.bas)} et ${prix(fin.haut)}` : 'pas encore calculée'}</span></div>
        <div className="kpi"><span className="small muted">Véhicules</span><b>{entier(flotte?.vehicules ?? sim.vehicules)}</b><span className="small">{flotte?.trouve ? 'dans votre flotte' : 'hypothèse'}</span></div>
        <div className="kpi dark"><span className="small muted">Économie estimée</span><b>{res ? entier(res.economieAnnuelleEur) + ' €' : '—'}</b><span className="small">par an</span></div>
      </div>
      <div className="fgrid">
        <div style={{ display: 'grid', gap: 18 }}>
          <div className="panel">
            <div className="hd"><h2>Historique et prévision</h2>
              <div className="row2">
                <label className="small" htmlFor="dep">Département</label>
                <input id="dep" className="inp num" style={{ width: 90, minHeight: 44 }} value={dep} maxLength={3} onChange={e => /^(\d{0,2}|2[AB]|97\d?)$/i.test(e.target.value) && setDep(e.target.value.toUpperCase())} />
                <div className="seg" role="group" aria-label="Carburant du graphique">{CARBURANTS.map(c => <button key={c} type="button" aria-pressed={c === carburant} onClick={() => setCarburant(c)}>{c}</button>)}</div>
              </div></div>
            <Graphique histo={histo} prev={prev} />
            <p className="small" style={{ margin: '10px 0 0' }}>
              {prev?.modeleRetenu
                ? <>Pointillés : prévision du modèle {prev.modeleRetenu === 'naive' ? 'de référence (« demain = aujourd’hui »)' : prev.modeleRetenu}, qui se trompe en moyenne de <b className="num">{prix(prev.maeRetenu)} €/L</b> (référence naïve : {prix(prev.maeNaive)} €/L). La zone colorée montre cette marge. Calcul du {prev.dateCalcul ? jourCourt(prev.dateCalcul) : ''}</>
                : 'La prévision n’est pas encore disponible pour ce département et ce carburant.'}
            </p>
          </div>
        </div>
        <div style={{ display: 'grid', gap: 18 }}>
          <div className="panel">
            <h2>Simulateur d'économies</h2>
            <p className="small muted" style={{ margin: '6px 0 12px' }}>Faire le plein hors autoroute plutôt que sur les aires, pour toute la flotte.</p>
            <form className="sim" onSubmit={simuler}>
              {([['vehicules', 'Véhicules', 1], ['litresParVehicule', 'Litres par véhicule et par an', 100], ['partAutoroute', 'Part autoroute actuelle (%)', 1], ['objectifAutoroute', 'Objectif (%)', 1]] as const).map(([k, l, step]) => (
                <div className="field" key={k}><label htmlFor={`s-${k}`}>{l}</label>
                  <input className="inp num" id={`s-${k}`} type="number" min={0} step={step} value={sim[k]} onChange={e => setSim({ ...sim, [k]: Number(e.target.value) })} /></div>))}
              <button className="btn p" type="submit" style={{ gridColumn: '1/-1', justifySelf: 'start' }}>Calculer</button>
            </form>
            <div className="res" aria-live="polite"><span className="small">Économie estimée</span><b>{res ? `${entier(res.economieAnnuelleEur)} € par an` : '—'}</b>
              {res && <span className="small">{entier(res.litresDeplaces)} L déplacés × écart mesuré de {prix(res.ecartEurL)} €/L entre autoroute et route ({res.fallbackNational ? `moyenne nationale, pas d’autoroute dans le ${dep}` : dep}) · {entier(res.economieParVehiculeEur)} € par véhicule</span>}</div>
            <p className="small muted" style={{ margin: '10px 0 0' }}>{res?.avertissement ?? 'Estimation à partir des derniers prix relevés, pas une garantie.'}</p>
          </div>
          {flotte?.alertes && (
            <div className="panel"><h2>Alertes et rapports reçus</h2>
              {flotte.alertes.length ? flotte.alertes.map((a: any) => <div className="alert ok" key={a.id_alerte}><span className="st">{a.type_alerte} · validé par {a.valide_par} le {dateMaj(a.valide_le)}</span><p style={{ margin: '4px 0 0' }}><b>{a.titre}</b></p><p className="small" style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap' }}>{a.contenu}</p></div>)
                : <p className="small muted">Aucune alerte validée pour le moment.</p>}</div>)}
        </div>
      </div>
    </section>
  )
}
