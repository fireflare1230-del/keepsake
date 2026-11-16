/**
 * Runs before every Vitest file.
 * - Adds the jest-dom matchers (toBeInTheDocument, toHaveAccessibleName, ...).
 * - Unmounts React trees and wipes browser storage between tests, so one
 *   test can never leak a profile or an API key into the next.
 */
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
})
