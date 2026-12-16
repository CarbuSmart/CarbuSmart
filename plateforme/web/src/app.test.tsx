import { describe, expect, it, vi, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { couleur, prix, quintiles, PALETTE } from './format'
import { libelleRole, vuesPour } from './App'
import { CarteAction } from './vues/Validations'
import { Graphique } from './vues/Flotte'

afterEach(cleanup)

describe('format', () => {
  it('prix à trois décimales à la française', () => {
    expect(prix(1.616)).toBe('1,616')
    expect(prix(null)).toBe('—')
  })
  it('quintiles et couleurs', () => {
    const b = quintiles([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(b).toHaveLength(4)
    expect(couleur(1, b)).toBe(PALETTE[0])
    expect(couleur(10, b)).toBe(PALETTE[4])
  })
})

describe('navigation par rôle', () => {
  it('un conducteur ne voit ni la flotte ni les validations', () => {
    const ids = vuesPour({ id: 'a', nom: 'a', roles: ['conducteur'], entrepriseId: 1 }).map(v => v.id)
    expect(ids).toEqual(['conducteur', 'carte', 'assistant'])
  })
  it('un gestionnaire voit le cockpit et l’écran de validation', () => {
    const ids = vuesPour({ id: 'a', nom: 'a', roles: ['gestionnaire'], entrepriseId: 1 }).map(v => v.id)
    expect(ids).toContain('flotte'); expect(ids).toContain('pro')
  })
})

describe('libellé du rôle', () => {
  it('affiche le rôle le plus élevé avec les noms de la charte', () => {
    expect(libelleRole({ id: 'a', nom: 'a', roles: ['conducteur'], entrepriseId: 1 })).toBe('Conducteur')
    expect(libelleRole({ id: 'a', nom: 'a', roles: ['conducteur', 'gestionnaire'], entrepriseId: 1 })).toBe('Gestionnaire de flotte')
    expect(libelleRole({ id: 'a', nom: 'a', roles: ['charge_clientele'], entrepriseId: null })).toBe('Gestionnaire de compte')
  })
})

describe('écran de validation', () => {
  const a = { source: 'workflow' as const, id: 'rapportHebdo', runId: 'r1', proposition: { titre: 'Rapport semaine 5', contenu: 'Brouillon', typeAlerte: 'rapport', entrepriseId: 1 } }
  it('le contenu modifié est transmis à la validation', async () => {
    const onDecide = vi.fn().mockResolvedValue(undefined)
    render(<CarteAction a={a} onDecide={onDecide} />)
    fireEvent.change(screen.getByLabelText(/Contenu/), { target: { value: 'Texte relu' } })
    fireEvent.click(screen.getByRole('button', { name: 'Valider et publier' }))
    await waitFor(() => expect(onDecide).toHaveBeenCalledWith(a, true, 'Texte relu', ''))
  })
  it('impossible de valider un contenu vide', () => {
    render(<CarteAction a={{ ...a, proposition: { ...a.proposition, contenu: '' } }} onDecide={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Valider et publier' })).toHaveProperty('disabled', true)
  })
})

describe('graphique', () => {
  it('donne une alternative textuelle (RGAA)', () => {
    render(<Graphique histo={[{ date: '2026-01-01', prix: 1.6 }, { date: '2026-01-02', prix: 1.62 }]} prev={{ dateCalcul: '2026-01-02', modeleRetenu: 'ridge', maeRetenu: 0.01, maeNaive: 0.02, jours: [{ date: '2026-01-03', prix: 1.63, bas: 1.62, haut: 1.64 }] }} />)
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('1,630')
    expect(screen.getByText(/prévision\)/)).toBeTruthy()
  })
})
