import { defineConfig } from '@playwright/test'

/**
 * End-to-end tests run against the real dev server on the two iPad sizes
 * Keepsake is designed for. WebKit (Safari) is added in CI in Phase 7.
 *
 * One extra project, `built-site`, runs `*.built.spec.ts` against the real
 * production build (`vite preview`), because the Content-Security-Policy is
 * only added at build time and must be checked where it actually applies.
 */
const PORT = 5199
const BUILT_PORT = 5198
const BUILT_SPECS = /.*\.built\.spec\.ts/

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
      testIgnore: BUILT_SPECS,
      use: { browserName: 'chromium', viewport: { width: 1024, height: 768 } },
    },
    {
      name: 'ipad-portrait',
      testIgnore: BUILT_SPECS,
      use: { browserName: 'chromium', viewport: { width: 820, height: 1180 } },
    },
    {
      name: 'built-site',
      testMatch: BUILT_SPECS,
      use: {
        browserName: 'chromium',
        viewport: { width: 1024, height: 768 },
        baseURL: `http://localhost:${BUILT_PORT}`,
      },
    },
  ],
  webServer: [
    {
      command: `npm run dev -- --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: `npm run build && npm run preview -- --port ${BUILT_PORT} --strictPort`,
      url: `http://localhost:${BUILT_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
})
