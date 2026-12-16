export const CARBURANTS = ['Gazole', 'SP95', 'E10', 'SP98', 'E85', 'GPLc'] as const
export type Carburant = (typeof CARBURANTS)[number]

const nf3 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
export const prix = (p: number | null | undefined) => (p == null ? '—' : nf3.format(p))
export const entier = (n: number | null | undefined) => (n == null ? '—' : new Intl.NumberFormat('fr-FR').format(n))
export const km = (d: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 }).format(d) + ' km'

/** « 31 janv. 14:05 » : date de mise à jour toujours visible à côté d'un prix. */
export function dateMaj(iso: string | null | undefined) {
  if (!iso) return 'date inconnue'
  return new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' })
}
export const jourCourt = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })

export const RAISONS: Record<string, string> = {
  rupture: 'en rupture de ce carburant',
  fermeture_temporaire: 'fermée temporairement',
  fermee_a_cette_heure: 'fermée à cette heure',
  autoroute: 'sur autoroute (exclue)',
  sans_prix: 'ne vend pas ce carburant',
  prix_ancien: 'prix de plus de 7 jours',
}

/** Classes de couleur de la carte : quintiles des prix affichés. */
export function quintiles(valeurs: number[]): number[] {
  const v = [...valeurs].sort((a, b) => a - b)
  if (!v.length) return []
  return [0.2, 0.4, 0.6, 0.8].map(q => v[Math.floor(q * (v.length - 1))])
}
/** Du moins cher (orange foncé) au plus cher (gris), couleurs du design system CarbuSmart. */
export const PALETTE = ['#7C2D12', '#C2410C', '#EA580C', '#8D8D86', '#55554F']
export const couleur = (p: number, b: number[]) => PALETTE[b.length ? (p <= b[0] ? 0 : p <= b[1] ? 1 : p <= b[2] ? 2 : p <= b[3] ? 3 : 4) : 1]
