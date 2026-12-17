import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { Carte, Point } from '../Carte'
import { CARBURANTS, Carburant, entier, PALETTE, prix, quintiles } from '../format'
import { Fiche } from './Stations'

type Brut = { id: string; lat: number; lon: number; a: boolean; ad: string; v: string; p: number; m: string }

export function VueCarte() {
  const [carburant, setCarburant] = useState<Carburant>('Gazole')
  const [sansAutoroute, setSansAutoroute] = useState(false)
  const [data, setData] = useState<{ instant: string; stations: Brut[] } | null>(null)
  const [err, setErr] = useState('')
  const [sel, setSel] = useState<string | null>(null)
  const [vue, setVue] = useState<Point[]>([])

  useEffect(() => { setData(null); api(`/stations/carte?carburant=${carburant}`).then(setData).catch(e => setErr(e.message)) }, [carburant])

  const ref = data ? new Date(data.instant.replace(' ', 'T')).getTime() : 0
  const stations = useMemo(() => (data?.stations ?? []).filter(s => !(sansAutoroute && s.a)), [data, sansAutoroute])
  const points = useMemo(() => stations.map(s => ({ id: s.id, lat: s.lat, lon: s.lon, p: s.p, ecartee: ref - new Date(s.m).getTime() > 7 * 864e5 })), [stations])
  const bornes = useMemo(() => quintiles(stations.map(s => s.p)), [stations])
  const parId = useMemo(() => new Map(stations.map(s => [s.id, s])), [stations])
  const top = vue.filter(p => !p.ecartee).sort((a, b) => a.p! - b.p!).slice(0, 8)

  return (
    <section className="v" aria-labelledby="h-map">
      <div className="top">
        <div><h1 id="h-map">Toutes les stations</h1>
          <p className="muted" style={{ margin: '8px 0 0' }}>{data ? `${entier(stations.length)} stations avec un prix de ${carburant}. Cliquez sur un point pour voir ses prix.` : 'Chargement des stations…'}</p></div>
      </div>
      {err && <p className="etat err" role="alert">{err}</p>}
      <div className="mgrid">
        <div className="mapw">
          {data && <Carte points={points} bornes={bornes} selection={sel} onSelect={setSel} onVue={setVue}
            libelle="Carte de France des stations-service, colorées selon le prix. Flèches pour déplacer, plus et moins pour zoomer ; la liste des moins chères est à côté." />}
          <div className="mbar">
            <div className="seg" role="group" aria-label="Carburant affiché">{CARBURANTS.map(c => <button key={c} type="button" aria-pressed={c === carburant} onClick={() => setCarburant(c)}>{c}</button>)}</div>
            <label className="sw" style={{ background: 'var(--card)', borderRadius: 999, padding: '0 14px', boxShadow: '0 0 0 1px var(--line)' }}>
              <input type="checkbox" checked={sansAutoroute} onChange={e => setSansAutoroute(e.target.checked)} /> Sans autoroute</label>
          </div>
          {bornes.length > 0 && (
            <div className="legend"><b>{carburant}, dernier prix (€/L)</b><div className="lr">
              {PALETTE.map((c, i) => <span key={c}><i style={{ background: c }} />{i === 0 ? `≤ ${prix(bornes[0])}` : i === 4 ? `> ${prix(bornes[3])}` : `${prix(bornes[i - 1])}–${prix(bornes[i])}`}</span>)}
              <span><i style={{ background: 'transparent', boxShadow: 'inset 0 0 0 2px var(--ink2)' }} />prix de plus de 7 jours</span>
            </div></div>)}
          {!data && !err && <div className="mload">Chargement des stations…</div>}
        </div>
        <div className="mside">
          <aside className="panel" aria-live="polite">{sel ? <Fiche id={sel} carburant={carburant} /> : <><h2>Cliquez sur une station</h2><p className="muted small" style={{ margin: '8px 0 0' }}>Ses prix, la date de chaque relevé, les ruptures et les horaires s'affichent ici.</p></>}</aside>
          <div className="panel"><h2 style={{ fontSize: 20 }}>Les moins chères dans la vue</h2><p className="small muted" style={{ margin: '4px 0 0' }}>Prix de moins de 7 jours uniquement.</p>
            <ul className="top10">{top.length ? top.map(p => <li key={p.id}><button type="button" onClick={() => setSel(p.id)}><b>{prix(p.p)}</b><span>{parId.get(p.id)?.ad}<br /><span className="muted">{parId.get(p.id)?.v}{parId.get(p.id)?.a ? ' · autoroute' : ''}</span></span></button></li>) : <li className="muted small">Aucune station dans cette vue.</li>}</ul></div>
        </div>
      </div>
    </section>
  )
}
