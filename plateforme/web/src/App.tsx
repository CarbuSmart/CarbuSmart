import { useEffect, useState } from 'react'
import { aRole, connecter, deconnecter, Utilisateur } from './api'
import { ICONES, LOGO } from './icones'
import { VueAssistant } from './vues/Assistant'
import { VueCarte } from './vues/CarteFrance'
import { VueFlotte } from './vues/Flotte'
import { VueStations } from './vues/Stations'
import { VueValidations } from './vues/Validations'

type Vue = 'conducteur' | 'carte' | 'flotte' | 'pro' | 'assistant'

/** Navigation selon le rôle Keycloak : le conducteur ne voit ni la flotte ni les validations. */
export function vuesPour(u: Utilisateur): { id: Vue; long: string; court: string }[] {
  const v: { id: Vue; long: string; court: string }[] = [
    { id: 'conducteur', long: 'Recherche de stations', court: 'Stations' },
    { id: 'carte', long: 'Carte des stations', court: 'Carte' },
  ]
  if (aRole(u, 'gestionnaire', 'charge_clientele')) v.push({ id: 'flotte', long: 'Tableau de bord flotte', court: 'Flotte' }, { id: 'pro', long: 'Actions à valider', court: 'Valider' })
  v.push({ id: 'assistant', long: 'Assistant IA', court: 'Assistant' })
  return v
}

const ROLES: Record<string, string> = { conducteur: 'Conducteur', gestionnaire: 'Gestionnaire de flotte', charge_clientele: 'Gestionnaire de compte', admin: 'Administrateur' }
export const libelleRole = (u: Utilisateur) => ROLES[(['admin', 'charge_clientele', 'gestionnaire', 'conducteur'] as const).find(r => u.roles.includes(r)) ?? 'conducteur']
const initiales = (nom: string) => nom.split(/[\s.@_-]+/).filter(Boolean).slice(0, 2).map(m => m[0]!.toUpperCase()).join('')

export function Coquille({ u, instant }: { u: Utilisateur; instant: string }) {
  const vues = vuesPour(u)
  const lire = (): Vue => { const h = location.hash.slice(1) as Vue; return vues.some(v => v.id === h) ? h : 'conducteur' }
  const [vue, setVue] = useState<Vue>(lire)
  useEffect(() => { const f = () => { setVue(lire()); document.getElementById('main')?.focus() }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])
  useEffect(() => { document.title = `${vues.find(v => v.id === vue)?.long} · CarbuSmart` }, [vue])
  return (
    <>
      <a className="skip" href="#main">Aller au contenu</a>
      <div className="app">
        <nav className="side" aria-label="Menu principal">
          <div className="brand">{LOGO}CarbuSmart</div>
          <div className="nav">
            {vues.map(v => <a key={v.id} href={`#${v.id}`} aria-current={v.id === vue ? 'page' : undefined}>{ICONES[v.id] ?? ICONES.pro}<span className="lg">{v.long}</span><span className="sh">{v.court}</span></a>)}
          </div>
          <div className="sidefoot">
            <p style={{ margin: 0 }}><b>Prix relevés au {new Date(instant.replace(' ', 'T')).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}</b>Open data prix-carburants, mis à jour toutes les 30 minutes.</p>
            <div className="user"><span className="av" aria-hidden="true">{initiales(u.nom)}</span><div>{u.nom}<span>{libelleRole(u)}</span><button type="button" onClick={deconnecter}>Se déconnecter</button></div></div>
          </div>
        </nav>
        <main id="main" tabIndex={-1}>
          {vue === 'conducteur' && <VueStations />}
          {vue === 'carte' && <VueCarte />}
          {vue === 'flotte' && <VueFlotte u={u} />}
          {vue === 'pro' && <VueValidations u={u} />}
          {vue === 'assistant' && <VueAssistant allerValidations={aRole(u, 'gestionnaire', 'charge_clientele') ? () => (location.hash = 'pro') : undefined} />}
          <footer className="small muted" style={{ marginTop: 40 }}>CarbuSmart, plateforme DATACarbu pour Routalis. Prix : open data prix-carburants (data.economie.gouv.fr). Prévisions et économies : estimations.</footer>
        </main>
      </div>
    </>
  )
}

export function App() {
  const [etat, setEtat] = useState<{ u: Utilisateur; instant: string } | { erreur: string } | null>(null)
  useEffect(() => { connecter().then(r => setEtat({ u: r.utilisateur, instant: r.config.instant })).catch(e => setEtat({ erreur: e.message })) }, [])
  if (!etat) return <main id="main" style={{ padding: 40 }}><p>Connexion à CarbuSmart…</p></main>
  if ('erreur' in etat) return <main id="main" style={{ padding: 40 }}><h1>CarbuSmart</h1><p className="etat err" role="alert">{etat.erreur}</p><p>L’accès est réservé aux clients Routalis. Contactez votre chargé de clientèle pour obtenir un compte.</p></main>
  return <Coquille u={etat.u} instant={etat.instant} />
}
