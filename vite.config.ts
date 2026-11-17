import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

/**
 * Content-Security-Policy for the built site.
 *
 * The browser itself enforces "this page may only talk to api.anthropic.com
 * and may only run its own code": no analytics, no third-party scripts, no
 * remote fonts, no embedded frames. It is added at build time only, because
 * the dev server needs inline scripts and a websocket for hot reload.
 *
 * 'unsafe-inline' is allowed for styles only (React sets a few style
 * attributes); scripts stay strictly same-origin.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  // The build inlines a few tiny font files as data: URLs. They are local.
  "font-src 'self' data:",
  "media-src 'self' blob:",
  'connect-src https://api.anthropic.com',
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ')

function contentSecurityPolicy(): Plugin {
  return {
    name: 'keepsake-csp',
    apply: 'build',
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY },
          injectTo: 'head-prepend',
        },
      ]
    },
  }
}

// base: './' makes the built site work when opened as a local file
// AND when hosted in a subfolder (GitHub Pages etc.) — no server required.
export default defineConfig({
  plugins: [react(), contentSecurityPolicy()],
  base: './',
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // Unit tests live next to the code. Playwright owns e2e/.
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    restoreMocks: true,
  },
})
