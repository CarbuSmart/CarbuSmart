import Keycloak from 'keycloak-js'

export type Role = 'conducteur' | 'gestionnaire' | 'charge_clientele' | 'admin'
export type Utilisateur = { id: string; nom: string; roles: Role[]; entrepriseId: number | null }
export type Config = { keycloakUrl?: string; realm: string; clientId: string; instant: string }

let kc: Keycloak | null = null
let jetonFixe: string | null = null
/** Aperçu local et tests uniquement : le jeton reste vérifié par l'API. */
export const utiliserJeton = (t: string) => { jetonFixe = t }

/** Connexion Keycloak (code + PKCE). Aucun compte public : les identifiants sont créés par Routalis. */
export async function connecter(): Promise<{ config: Config; utilisateur: Utilisateur }> {
  const config: Config = await (await fetch('/api/config')).json()
  if (!config.keycloakUrl) throw new Error("L'authentification n'est pas encore configurée sur ce serveur.")
  kc = new Keycloak({ url: config.keycloakUrl, realm: config.realm, clientId: config.clientId })
  await kc.init({ onLoad: 'login-required', pkceMethod: 'S256', checkLoginIframe: false })
  const utilisateur = await api<Utilisateur>('/moi')
  return { config, utilisateur }
}

export const deconnecter = () => kc?.logout({ redirectUri: location.origin })

export class ErreurApi extends Error {
  constructor(message: string, readonly statut: number) { super(message) }
}

/** Seul accès aux données : l'API REST, avec le jeton de l'utilisateur. */
export async function api<T = any>(chemin: string, corps?: unknown): Promise<T> {
  if (kc) await kc.updateToken(30).catch(() => kc!.login())
  const r = await fetch('/api' + chemin, {
    method: corps === undefined ? 'GET' : 'POST',
    headers: { ...(kc?.token || jetonFixe ? { Authorization: `Bearer ${kc?.token ?? jetonFixe}` } : {}), ...(corps === undefined ? {} : { 'content-type': 'application/json' }) },
    body: corps === undefined ? undefined : JSON.stringify(corps),
  })
  const json = await r.json().catch(() => ({}))
  if (!r.ok) throw new ErreurApi(Array.isArray(json.message) ? json.message.join(', ') : json.message ?? 'Erreur du serveur', r.status)
  return json as T
}

export const aRole = (u: Utilisateur, ...r: Role[]) => u.roles.includes('admin') || r.some(x => u.roles.includes(x))
