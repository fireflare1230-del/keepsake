import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// base: './' makes the built site work when opened as a local file
// AND when hosted in a subfolder (GitHub Pages etc.) — no server required.
export default defineConfig({
  plugins: [react()],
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
