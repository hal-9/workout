import { defineConfig, devices } from '@playwright/test';

// Browser-Smokes gegen den echten Build und eine leere Temp-Datenbank.
// WebKit ist eine Emulation — sie ersetzt keine Abnahme auf einem iPhone.
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.js',
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  use: { baseURL: 'http://localhost:4319', locale: 'de-DE', timezoneId: 'Europe/Berlin', reducedMotion: 'reduce', trace: 'retain-on-failure' },
  webServer: { command: 'node e2e/server.mjs', port: 4319, reuseExistingServer: false },
  projects: [
    { name: 'chromium', use: { ...devices['Pixel 7'], launchOptions: { args: ['--disable-audio-output'] } } },
    { name: 'webkit-emulation', use: { ...devices['iPhone SE'] }, testMatch: '**/layout.spec.js' },
  ],
});
