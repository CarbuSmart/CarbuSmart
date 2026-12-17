import { defineConfig, devices } from '@playwright/test'

// Démarre l'API en mode développement (jetons factices, refusé en production) et le front Vite.
// Base : APP_DATABASE_URL (base de test avec 02 + 06 + 07 et un extrait de données).
export default defineConfig({
  testDir: './tests',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'rapport' }]],
  use: { baseURL: 'http://localhost:5173', trace: 'retain-on-failure', locale: 'fr-FR', timezoneId: 'Europe/Paris' },
  projects: [
    { name: 'ordinateur', use: { ...devices['Desktop Chrome'] } },
    { name: 'telephone', use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    { command: 'node ../api/dist/test/serveur-dev.js', url: 'http://localhost:3000/api/sante', reuseExistingServer: !process.env.CI, env: { WEB_DIST: 'aucun', DATE_REFERENCE: process.env.DATE_REFERENCE ?? '2026-01-31 20:00' } },
    { command: 'npm --prefix ../web run dev -- --port 5173 --strictPort', url: 'http://localhost:5173/apercu.html', reuseExistingServer: !process.env.CI },
  ],
})
