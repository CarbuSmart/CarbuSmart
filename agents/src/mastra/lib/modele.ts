/** Variable d'environnement qui porte la clé du fournisseur de modèle choisi (null pour le modèle simulé). */
export function cleRequise(modele: string | undefined): string | null {
  const m = modele ?? 'mistral/mistral-small-latest'
  if (m === 'mock') return null
  const fournisseur = m.split('/')[0]
  const cles: Record<string, string> = { mistral: 'MISTRAL_API_KEY', groq: 'GROQ_API_KEY' }
  const cle = cles[fournisseur]
  if (!cle) throw new Error(`Fournisseur de modèle non prévu : ${fournisseur} (mistral ou groq)`)
  return cle
}
