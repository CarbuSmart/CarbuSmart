/**
 * Script idempotent de création / mise à jour des comptes de démonstration dans Keycloak.
 * Aucun secret n'est stocké dans ce fichier : tous les mots de passe sont lus depuis
 * les variables d'environnement.
 *
 * Variables requises :
 *   KEYCLOAK_URL=https://auth.carbulis.duckdns.org
 *   KEYCLOAK_ADMIN_PASSWORD=...
 *   DEMO_CONDUCTEUR_MDP=...
 *   DEMO_GESTIONNAIRE_MDP=...
 *   DEMO_CLIENTELE_MDP=...
 *
 * Variables optionnelles :
 *   KEYCLOAK_REALM=carbusmart
 *   KEYCLOAK_ADMIN_USER=admin
 *   DEMO_ENTREPRISE_ID=1
 */

const urlBase = (process.env.KEYCLOAK_URL ?? '').replace(/\/+$/, '');
const realm = process.env.KEYCLOAK_REALM ?? 'carbusmart';
const adminUser = process.env.KEYCLOAK_ADMIN_USER ?? 'admin';
const adminPassword = process.env.KEYCLOAK_ADMIN_PASSWORD ?? '';
const entrepriseId = String(process.env.DEMO_ENTREPRISE_ID ?? '1');

const COMPTES = [
  {
    email: 'conducteur@carbusmart.demo',
    firstName: 'Conducteur',
    lastName: 'Demo',
    role: 'conducteur',
    mdp: process.env.DEMO_CONDUCTEUR_MDP ?? '',
    entreprise: true,
  },
  {
    email: 'gestionnaire@carbusmart.demo',
    firstName: 'Gestionnaire',
    lastName: 'Flotte',
    role: 'gestionnaire',
    mdp: process.env.DEMO_GESTIONNAIRE_MDP ?? '',
    entreprise: true,
  },
  {
    email: 'clientele@carbusmart.demo',
    firstName: 'Charge',
    lastName: 'Clientele',
    role: 'charge_clientele',
    mdp: process.env.DEMO_CLIENTELE_MDP ?? '',
    entreprise: false,
  },
];

function verifierEnv() {
  const manquantes = [];
  if (!urlBase) manquantes.push('KEYCLOAK_URL');
  if (!adminPassword) manquantes.push('KEYCLOAK_ADMIN_PASSWORD');
  if (!process.env.DEMO_CONDUCTEUR_MDP) manquantes.push('DEMO_CONDUCTEUR_MDP');
  if (!process.env.DEMO_GESTIONNAIRE_MDP) manquantes.push('DEMO_GESTIONNAIRE_MDP');
  if (!process.env.DEMO_CLIENTELE_MDP) manquantes.push('DEMO_CLIENTELE_MDP');
  if (manquantes.length) {
    throw new Error(`Variables d'environnement manquantes : ${manquantes.join(', ')}`);
  }
  for (const c of COMPTES) {
    if (c.mdp.length < 12) {
      throw new Error(`Mot de passe trop court pour ${c.email} (minimum 12 caractères requis par Keycloak).`);
    }
  }
}

async function obtenirJetonAdmin() {
  const corps = new URLSearchParams({
    grant_type: 'password',
    client_id: 'admin-cli',
    username: adminUser,
    password: adminPassword,
  });
  const res = await fetch(`${urlBase}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: corps,
  });
  if (!res.ok) {
    throw new Error(`Échec authentification admin Keycloak (${res.status})`);
  }
  const data = await res.json();
  return data.access_token;
}

async function reqKc(token, chemin, options = {}) {
  const res = await fetch(`${urlBase}/admin/realms/${encodeURIComponent(realm)}${chemin}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    },
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Keycloak ${options.method ?? 'GET'} ${chemin} -> ${res.status} ${txt.slice(0, 200)}`);
  }
  if (res.status === 204 || res.status === 201) return null;
  const ct = res.headers.get('content-type') ?? '';
  return ct.includes('application/json') ? res.json() : null;
}

async function assurerCompte(token, compte) {
  const existants = await reqKc(token, `/users?email=${encodeURIComponent(compte.email)}&exact=true`);
  const payload = {
    username: compte.email,
    email: compte.email,
    firstName: compte.firstName,
    lastName: compte.lastName,
    enabled: true,
    emailVerified: true,
    attributes: compte.entreprise ? { entreprise_id: [entrepriseId] } : {},
  };

  let userId = existants?.[0]?.id;
  if (!userId) {
    await reqKc(token, '/users', { method: 'POST', body: JSON.stringify(payload) });
    const apres = await reqKc(token, `/users?email=${encodeURIComponent(compte.email)}&exact=true`);
    userId = apres?.[0]?.id;
    if (!userId) throw new Error(`Utilisateur créé introuvable : ${compte.email}`);
  } else {
    await reqKc(token, `/users/${userId}`, { method: 'PUT', body: JSON.stringify(payload) });
  }

  await reqKc(token, `/users/${userId}/reset-password`, {
    method: 'PUT',
    body: JSON.stringify({ type: 'password', temporary: false, value: compte.mdp }),
  });

  const roleObj = await reqKc(token, `/roles/${encodeURIComponent(compte.role)}`);
  await reqKc(token, `/users/${userId}/role-mappings/realm`, {
    method: 'POST',
    body: JSON.stringify([{ id: roleObj.id, name: roleObj.name }]),
  });

  console.log(`OK ${compte.email} (rôle=${compte.role}${compte.entreprise ? `, entreprise_id=${entrepriseId}` : ', multi-entreprises'})`);
}

async function main() {
  verifierEnv();
  const token = await obtenirJetonAdmin();
  for (const c of COMPTES) {
    await assurerCompte(token, c);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
