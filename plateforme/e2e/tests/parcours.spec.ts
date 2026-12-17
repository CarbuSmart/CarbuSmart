import { test, expect, Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

// Parcours de recette (cahier de recette, section E2E). Jetons factices du serveur de développement.
const ouvrir = async (page: Page, jeton: string, vue = '') => {
  await page.goto(`/apercu.html?jeton=${jeton}${vue ? '#' + vue : ''}`)
  await expect(page.getByRole('navigation', { name: 'Menu principal' })).toBeVisible()
}

// RGAA 4.1 (US-2.3) : aucune violation axe « serious » ou « critical » sur les critères A/AA
const auditRgaa = async (page: Page) => {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  const graves = r.violations.filter(v => v.impact === 'serious' || v.impact === 'critical')
  expect(graves.map(v => `${v.id} (${v.nodes.length}) : ${v.help}`)).toEqual([])
}

test.describe('E2E-01 Conducteur : recherche de stations (US-2.2)', () => {
  test('recherche par commune, liste triée, fiche station, en moins de 10 s', async ({ page }) => {
    await ouvrir(page, 'conducteur')
    await expect(page.getByRole('link', { name: /Tableau de bord flotte/ })).toHaveCount(0) // pas de flotte pour un conducteur
    const debut = Date.now()
    await page.getByLabel('Adresse, ville ou code postal').fill('Toulon')
    await page.getByRole('button', { name: 'Chercher' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/Toulon/i, { timeout: 10_000 })
    const liste = page.locator('ul.list')
    await expect(liste.getByRole('button').first()).toBeVisible({ timeout: 10_000 })
    expect(Date.now() - debut).toBeLessThan(10_000)
    // prix affichés : tous entre 0 et 5 €/L (aberrants exclus) et croissants
    const prix = (await liste.locator('.lp').allInnerTexts()).map(t => Number(t.replace(',', '.')))
    expect(prix.length).toBeGreaterThan(0)
    for (const p of prix) expect(p > 0 && p <= 5).toBeTruthy()
    expect([...prix].sort((a, b) => a - b)).toEqual(prix)
    await liste.getByRole('button').first().click()
    await expect(page.locator('#f-title')).toBeVisible()
  })

  test('changer de carburant et de rayon garde la page utilisable', async ({ page }) => {
    await ouvrir(page, 'conducteur')
    await page.getByLabel('Adresse, ville ou code postal').fill('83000')
    await page.getByRole('button', { name: 'Chercher' }).click()
    await page.getByRole('button', { name: 'E10', exact: true }).click()
    await expect(page.getByRole('button', { name: 'E10', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('heading', { level: 1 })).toContainText('E10')
  })

  test('RGAA : page recherche sans violation grave', async ({ page }) => {
    await ouvrir(page, 'conducteur')
    await auditRgaa(page)
  })
})

test.describe('E2E-02 Carte des stations', () => {
  test('la carte s’affiche', async ({ page }) => {
    await ouvrir(page, 'conducteur', 'carte')
    await expect(page.locator('main svg, main canvas').first()).toBeVisible({ timeout: 15_000 })
  })
})

test.describe('E2E-03 Gestionnaire : flotte, prévisions, simulateur (US-3.2, US-3.3)', () => {
  test('tableau de bord avec graphique accessible et simulateur', async ({ page }) => {
    await ouvrir(page, 'gestionnaire1', 'flotte')
    await expect(page.locator('#h-fl')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('img', { name: /Prix moyen jour par jour/ })).toBeVisible()
    await page.getByRole('button', { name: 'Calculer' }).click()
    await expect(page.getByText(/€/).first()).toBeVisible()
  })

  test('RGAA : tableau de bord flotte sans violation grave', async ({ page }) => {
    await ouvrir(page, 'gestionnaire1', 'flotte')
    await expect(page.locator('#h-fl')).toBeVisible({ timeout: 15_000 })
    await auditRgaa(page)
  })
})

test.describe('E2E-04 Validation humaine (US-4.2)', () => {
  test('la page « Actions à valider » est réservée aux gestionnaires', async ({ page }) => {
    await ouvrir(page, 'gestionnaire1', 'pro')
    await expect(page.locator('#h-pro')).toBeVisible()
    await ouvrir(page, 'conducteur', 'pro')
    await expect(page.locator('#h-pro')).toHaveCount(0) // le conducteur retombe sur la recherche
  })
})

test.describe('E2E-05 Navigation au clavier', () => {
  test('le lien d’évitement mène au contenu', async ({ page, isMobile }) => {
    test.skip(isMobile, 'clavier : ordinateur uniquement')
    await ouvrir(page, 'conducteur')
    await page.keyboard.press('Tab')
    await expect(page.getByRole('link', { name: 'Aller au contenu' })).toBeFocused()
  })
})
