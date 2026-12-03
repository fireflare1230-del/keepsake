import { expect, test, type Page } from '@playwright/test'

/**
 * The free visit (no AI key) keeps the same safety promise as the AI visit:
 * a "Get [caretaker]" button is always on screen, and typed words that sound
 * like distress pause the visit and bring up the call screen.
 */

async function setUp(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Tour the sample family' }).first().click()
  await page.waitForURL(/#\/care/)
  await page.evaluate(() => {
    localStorage.setItem(
      'keepsake:settings',
      JSON.stringify({
        model: 'claude-haiku-5-5',
        readAloudEnabled: false,
        caretakerName: 'Sam',
        caretakerPhone: '555 123 4567',
      })
    )
  })
  await page.goto('/#/visit')
}

async function reachTalk(page: Page) {
  await page.getByRole('button', { name: /Hello/ }).click()
  await page.getByRole('button', { name: /Good/ }).first().click()
  await page.getByRole('button', { name: /Let’s talk/ }).click()
  await expect(page.getByText(/Today’s page/)).toBeVisible()
}

test('the help button is always there and comes back to the visit', async ({ page }) => {
  await setUp(page)
  await page.getByRole('button', { name: 'Get Sam' }).click()
  await expect(page.getByRole('alertdialog')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Call Sam' })).toHaveAttribute('href', 'tel:5551234567')
  await page.getByRole('button', { name: 'Back to our visit' }).click()
  await expect(page.getByRole('button', { name: /Hello/ })).toBeVisible()
})

test('typed distress pauses the free visit and logs it for the caretaker', async ({ page }) => {
  await setUp(page)
  await reachTalk(page)
  await page.getByLabel('Or say it in your own words').fill("I'm scared and I can't breathe")
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByRole('alertdialog')).toBeVisible()
  await page.getByRole('button', { name: 'Carry on with the visit' }).click()
  await expect(page.getByText(/Today’s page/)).toBeVisible()

  // Again, and this time end it; the caretaker's summary carries the note.
  await page.getByLabel('Or say it in your own words').fill('I fell and I am hurt')
  await page.getByRole('button', { name: 'Send' }).click()
  await page.getByRole('button', { name: 'End the visit' }).click()
  await expect(page.getByText(/That was a lovely visit/)).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() => {
        const key = Object.keys(localStorage).find((k) => k.startsWith('keepsake:visits:'))
        const visits = JSON.parse(localStorage.getItem(key ?? '') ?? '[]')
        const flags: string[] = visits[0]?.summary?.flags ?? []
        return flags.filter((f) => f.includes('paused the visit')).length
      })
    )
    .toBe(2)
})
