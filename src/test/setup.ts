/**
 * Runs before every Vitest file.
 * - Adds the jest-dom matchers (toBeInTheDocument, toHaveAccessibleName, ...).
 * - Unmounts React trees and wipes browser storage between tests, so one
 *   test can never leak a profile or an API key into the next.
 *
 * Data-layer and Lane tests run in the plain Node environment
 * (`// @vitest-environment node` on line 1), where there is no browser
 * storage; the wipe is skipped there.
 */
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(() => {
  cleanup()
  if (typeof localStorage !== 'undefined') localStorage.clear()
  if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
})
