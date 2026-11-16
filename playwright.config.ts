import { defineConfig } from '@playwright/test'

/**
 * End-to-end tests run against the real dev server on the two iPad sizes
 * Keepsake is designed for. WebKit (Safari) is added in CI in Phase 7.
 */
const PORT = 5199

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    hasTouch: true,
  },
  projects: [
    {
      name: 'ipad-landscape',
      use: { browserName: 'chromium', viewport: { width: 1024, height: 768 } },
    },
    {
      name: 'ipad-portrait',
      use: { browserName: 'chromium', viewport: { width: 820, height: 1180 } },
    },
  ],
  webServer: {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
