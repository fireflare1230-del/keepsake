import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

/** Phase 0 smoke tests: the app boots, and the first screen is accessible. */

test('the app opens without console errors', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))

  await page.goto('/')
  await expect(page).toHaveTitle(/Keepsake/)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  expect(errors).toEqual([])
})

test('landing page has no serious accessibility problems @a11y', async ({ page }) => {
  // The headline fades in word by word. Checking contrast halfway through a
  // fade gives a false failure, so the check runs with motion turned off
  // (the app honors this setting) and measures the finished page.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  const serious = results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.impact}: ${v.id} (${v.nodes.length} places) ${v.help}`)

  expect(serious).toEqual([])
})
