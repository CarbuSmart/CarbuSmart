import { FormEvent, useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { Carte } from '../Carte'
import { CARBURANTS, Carburant, dateMaj, km, prix, quintiles, RAISONS } from '../format'

export type StationAutour = {
  id: string; adresse: string; ville: string; cp: string; autoroute: boolean; lat: number; lon: number; distanceKm: number
  prix: number | null; miseAJour: string | null; ouverture: 'ouvert' | 'ferme' | 'inconnu'; prixAncien: boolean; raisonExclusion: string | null
}
type Resultat = { centre: { lat: number; lon: number; libelle: string }; instant: string; rayonKm: number; moinsChere: StationAutour | null; stations: StationAutour[] }

const RAYONS = [5, 10, 20]

export function Badges({ s }: { s: Pick<StationAutour, 'autoroute' | 'ouverture' | 'prixAncien'> }) {
  return (
    <span className="badges">
      {s.autoroute ? <span className="bd auto">Autoroute</span> : <span className="bd route">Route</span>}
      {s.ouverture === 'inconnu' && <span className="bd info">Horaires non renseignés</span>}
      {s.prixAncien && <span className="bd old">Prix ancien</span>}
    </span>
  )
}

export function Fiche({ id, carburant, onFermer }: { id: string; carburant?: string; onFermer?: () => void }) {
  const [f, setF] = useState<any>(null)
  const [err, setErr] = useState('')
  useEffect(() => { setF(null); setErr(''); api(`/stations/${id}`).then(setF).catch(e => setErr(e.message)) }, [id])
  if (err) return <p className="etat err">{err}</p>
  if (!f) return <p className="muted">Chargement de la station…</p>
  const enRupture = new Set(f.ruptures.map((r: any) => r.carburant))
  const nonVendu = new Set(f.ruptures.filter((r: any) => r.type === 'definitive').map((r: any) => r.carburant))
  const jour = new Date(f.instant.replace(' ', 'T')).toLocaleDateString('fr-FR', { weekday: 'long' })
  return (
    <div>
      {onFermer && <button className="btn s close" type="button" onClick={onFermer}>Fermer</button>}
      <span className="badges">{f.autoroute ? <span className="bd auto">Autoroute</span> : <span className="bd route">Route</span>}</span>
      <h2 id="f-title" style={{ margin: '10px 0 4px' }}>{f.adresse}</h2>
      <p className="muted" style={{ margin: 0 }}>{f.cp} {f.ville}</p>
      <div className="pgrid">
        {f.prix.map((p: any) => enRupture.has(p.carburant)
          ? <div className="pc r" key={p.carburant}><span className="small">{p.carburant}</span><b>Rupture</b></div>
          : <div className="pc" key={p.carburant} style={p.carburant === carburant ? { boxShadow: 'inset 0 0 0 2px var(--acc)' } : undefined}>
              <span className="small">{p.carburant}</span><b>{prix(p.prix)}</b><span className="small muted">maj {dateMaj(p.mise_a_jour)}</span>
            </div>)}
        {[...enRupture].filter(c => !f.prix.some((p: any) => p.carburant === c)).map(c => nonVendu.has(c)
          ? <div className="pc" key={String(c)}><span className="small muted">{String(c)}</span><b className="muted" style={{ fontSize: 18 }}>Non vendu</b></div>
          : <div className="pc r" key={String(c)}><span className="small">{String(c)}</span><b>Rupture</b></div>)}
      </div>
      {f.horaires.length > 0 && (
        <table className="hours"><caption className="sr">Horaires d'ouverture</caption><tbody>
          {f.horaires.map((h: any) => (
            <tr key={h.jour} className={h.jour.toLowerCase() === jour ? 'today' : ''}>
              <td>{h.jour}</td>
              <td style={{ textAlign: 'right' }}>{h.statut === 'Ferme' ? 'Fermé' : h.statut === 'Non renseigne' ? 'Non renseigné'
                : `${h.ouverture_1?.slice(0, 5)}–${h.fermeture_1?.slice(0, 5)}${h.ouverture_2 ? `, ${h.ouverture_2.slice(0, 5)}–${h.fermeture_2?.slice(0, 5)}` : ''}`}</td>
            </tr>))}
        </tbody></table>
      )}
      {f.services.length > 0 && <div className="chips">{f.services.slice(0, 12).map((s: string) => <span className="chip" key={s}>{s}</span>)}</div>}
      <div className="acts"><a className="btn s" href={`https://www.openstreetmap.org/directions?route=%3B${f.lat}%2C${f.lon}`} rel="noopener noreferrer" target="_blank">Itinéraire<span className="sr"> (nouvelle fenêtre)</span></a></div>
    </div>
  )
}

export function VueStations() {
  const [adresse, setAdresse] = useState('La Seyne-sur-Mer')
  const [carburant, setCarburant] = useState<Carburant>('Gazole')
  const [rayon, setRayon] = useState(10)
  const [sansAutoroute, setSansAutoroute] = useState(true)
  const [pos, setPos] = useState<{ lat: number; lon: number } | null>(null)
  const [res, setRes] = useState<Resultat | null>(null)
  const [err, setErr] = useState('')
  const [charge, setCharge] = useState(false)
  const [sel, setSel] = useState<string | null>(null)
  const [ouverte, setOuverte] = useState(false)
  const choisir = (id: string) => { setSel(id); setOuverte(true) }

  const chercher = async () => {
    setCharge(true); setErr('')
    const q = new URLSearchParams({ carburant, rayon: String(rayon), autoroute: sansAutoroute ? 'exclure' : 'inclure' })
    if (pos) { q.set('lat', String(pos.lat)); q.set('lon', String(pos.lon)) } else q.set('adresse', adresse)
    try { const r = await api<Resultat>('/stations?' + q); setRes(r); setSel(r.moinsChere?.id ?? null) }
    catch (e: any) { setErr(e.message) }
    finally { setCharge(false) }
  }
  useEffect(() => { chercher() }, [carburant, rayon, sansAutoroute, pos])

  const maPosition = () => navigator.geolocation?.getCurrentPosition(
    p => { setPos({ lat: p.coords.latitude, lon: p.coords.longitude }); setAdresse('Ma position') },
    () => setErr("Position refusée ou indisponible : saisissez une ville ou une adresse."))

  const eligibles = res?.stations.filter(s => !s.raisonExclusion) ?? []
  const ecartees = res?.stations.filter(s => s.raisonExclusion && s.raisonExclusion !== 'sans_prix') ?? []
  const bornes = useMemo(() => quintiles(eligibles.map(s => s.prix!)), [res])
  const points = useMemo(() => (res?.stations ?? []).filter(s => s.prix != null).map(s => ({ id: s.id, lat: s.lat, lon: s.lon, p: s.prix, ecartee: !!s.raisonExclusion, rupture: s.raisonExclusion === 'rupture' })), [res])
  const m = res?.moinsChere
  const plusChere = eligibles.at(-1)?.prix

  return (
    <section className="v" aria-labelledby="h-cond">
      <div className="top">
        <div><h1 id="h-cond">{carburant} autour de {res?.centre.libelle ?? adresse}</h1>
          <p className="muted" style={{ margin: '8px 0 0' }}>{res ? `${eligibles.length} stations ouvertes avec un prix récent dans un rayon de ${rayon} km.` : ' '}</p></div>
        {res && <span className="stamp">Prix au {dateMaj(res.instant.replace(' ', 'T') + ':00')}</span>}
      </div>
      <div className="cgrid">
        <div>
          <form className="panel search" role="search" onSubmit={(e: FormEvent) => { e.preventDefault(); setPos(null); if (!pos) chercher() }}>
            <div className="field"><label htmlFor="ville">Adresse, ville ou code postal</label>
              <div className="ask"><input id="ville" value={adresse} onChange={e => setAdresse(e.target.value)} autoComplete="street-address" />
                <button className="btn p" type="submit">Chercher</button></div>
              <button type="button" className="btn s" style={{ marginTop: 10 }} onClick={maPosition}>Utiliser ma position</button></div>
            <div><span className="lbl" id="l-carb">Carburant</span>
              <div className="seg" role="group" aria-labelledby="l-carb">{CARBURANTS.map(c => <button key={c} type="button" aria-pressed={c === carburant} onClick={() => setCarburant(c)}>{c}</button>)}</div></div>
            <div className="row2">
              <label className="sw"><input type="checkbox" checked={sansAutoroute} onChange={e => setSansAutoroute(e.target.checked)} /> Éviter les autoroutes</label>
              <div><span className="lbl" id="l-ray" style={{ display: 'inline', marginRight: 8 }}>Rayon</span>
                <div className="seg" role="group" aria-labelledby="l-ray" style={{ display: 'inline-flex', verticalAlign: 'middle' }}>
                  {RAYONS.map(r => <button key={r} type="button" aria-pressed={r === rayon} onClick={() => setRayon(r)}>{r} km</button>)}</div></div>
            </div>
          </form>
          {err && <p className="etat err" role="alert">{err}</p>}
          <div aria-live="polite" aria-busy={charge}>
            {m ? (
              <div className="hero">
                <div className="ring" style={{ ['--p' as any]: plusChere && plusChere > m.prix! ? '78%' : '50%' }}><div><b>{km(m.distanceKm)}</b>de vous</div></div>
                <div>
                  <span className="bd cheap">La moins chère du rayon</span>
                  <div className="price">{prix(m.prix)}<small>€/L</small></div>
                  <h2>{m.adresse}</h2>
                  <p className="muted" style={{ margin: 0 }}>{m.cp} {m.ville} · mis à jour {dateMaj(m.miseAJour)}</p>
                  {plusChere != null && plusChere > m.prix! && <p style={{ margin: '6px 0 0' }}>Soit <b className="num">{prix(plusChere - m.prix!)} €/L</b> de moins que la plus chère du rayon.</p>}
                  <div className="acts"><button className="btn p" type="button" onClick={() => choisir(m.id)}>Voir la fiche</button></div>
                </div>
              </div>
            ) : res && !charge && <p className="etat">Aucune station ouverte avec un prix récent dans ce rayon. Élargissez le rayon ou changez de carburant.</p>}
          </div>
          <div className="minimap">
            <Carte points={points} bornes={bornes} centre={res ? { ...res.centre, rayonKm: res.rayonKm } : undefined} selection={sel} onSelect={choisir}
              libelle={`Carte des stations dans un rayon de ${rayon} km. La liste ci-dessous donne les mêmes informations.`} />
          </div>
          <h2 className="sr">Stations du rayon, de la moins chère à la plus chère</h2>
          <ul className="list">
            {eligibles.slice(0, 30).map(s => (
              <li key={s.id}><button type="button" aria-current={s.id === sel} onClick={() => choisir(s.id)}>
                <span className="lp">{prix(s.prix)}</span>
                <span><span className="la">{s.adresse}</span><br /><span className="ls">{s.ville} · maj {dateMaj(s.miseAJour)}</span><br /><Badges s={s} /></span>
                <span className="km">{km(s.distanceKm)}</span>
              </button></li>))}
          </ul>
          {ecartees.length > 0 && (
            <details className="hid"><summary>{ecartees.length} stations écartées du classement (rupture, fermeture, prix ancien…)</summary>
              <ul>{ecartees.map(s => <li key={s.id}>{s.adresse}, {s.ville} : {RAISONS[s.raisonExclusion!]}{s.prix != null && ` (${prix(s.prix)} €/L)`}</li>)}</ul>
            </details>)}
        </div>
        <aside className={`panel fiche ${ouverte ? 'open' : ''}`} aria-labelledby="f-title">
          {sel ? <Fiche id={sel} carburant={carburant} onFermer={() => setOuverte(false)} /> : <p className="muted">Choisissez une station pour voir ses prix et ses horaires.</p>}
        </aside>
      </div>
    </section>
  )
}
