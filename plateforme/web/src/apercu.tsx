// Aperçu local (npm run dev puis /apercu.html?jeton=...) avec l'API lancée en mode développement. Non inclus dans le build.
import { createRoot } from 'react-dom/client'
import './styles.css'
import { api, utiliserJeton, Utilisateur } from './api'
import { Coquille } from './App'

const jeton = new URLSearchParams(location.search).get('jeton') ?? 'gestionnaire1'
utiliserJeton(jeton)
Promise.all([api<Utilisateur>('/moi'), api('/config')]).then(([u, c]) =>
  createRoot(document.getElementById('racine')!).render(<Coquille u={u} instant={c.instant} />))
