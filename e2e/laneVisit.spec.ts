import { expect, test, type Page } from '@playwright/test'

/**
 * Phase 4: a whole AI visit in a real browser, on both iPad sizes.
 *
 * The AI service is faked at the network edge, so these tests never spend
 * money or need a key. They check the screen, not the AI's wording.
 */

const LANE_REPLY = {
  track: 'reminiscence',
  distress: { level: 'none', reason: null },
  memoryTopic: 'summer evenings',
  srt: null,
  message: 'Summer evenings on the porch sound lovely. Who sat out there with you?',
  quickReplies: ['My sister', 'Tell me more', "I'd like to stop"],
  engagementSignal: 4,
}

const SUMMARY_REPLY = {
  overview: 'A calm, happy visit about summer evenings.',
  highlights: ['Talked about the porch'],
  moodArc: 'Happy from start to finish.',
  topicsThatSparkedJoy: ['summer evenings'],
  topicsToRevisit: [],
  distressNotes: [],
  srtProgress: null,
  engagement: 4,
  suggestedNextPrompt: null,
}

function fakeAnthropic(page: Page) {
  return page.route('https://api.anthropic.com/**', async (route) => {
    // A summary request carries the summary's schema, which has "overview".
    const isSummary = (route.request().postData() ?? '').includes('"overview"')
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        model: 'test',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: JSON.stringify(isSummary ? SUMMARY_REPLY : LANE_REPLY) }],
        usage: { input_tokens: 10, output_tokens: 10 },
      }),
    })
  })
}

/** Seed the sample family, then add a (fake) key and a caretaker to call. */
async function setUp(page: Page) {
  await fakeAnthropic(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Tour the sample family' }).first().click()
  await page.waitForURL(/#\/care/)
  await page.evaluate(() => {
    localStorage.setItem(
      'keepsake:settings',
      JSON.stringify({
        apiKey: 'sk-test-not-real',
        model: 'claude-haiku-4-5-20251001',
        readAloudEnabled: false,
        caretakerName: 'Sam',
        caretakerPhone: '555 123 4567',
      })
    )
  })
  await page.goto('/#/visit')
}

test('an AI visit runs from hello to goodbye', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await setUp(page)

  await expect(page.getByText(/Lane, your AI companion/)).toBeVisible()
  await page.getByRole('button', { name: /Happy/ }).click()

  await expect(page.getByText(/Who sat out there with you/)).toBeVisible()
  await page.getByRole('button', { name: 'My sister' }).click()

  // The stop and help buttons never move and are always there.
  await expect(page.getByRole('button', { name: 'Get Sam' })).toBeVisible()
  await page.getByRole('button', { name: "I'd like to stop" }).last().click()

  await expect(
    page.getByRole('heading', { name: /Thank you for spending time with me/ })
  ).toBeVisible()
  expect(errors).toEqual([])
})

test('"Get Sam" shows a call button and goes back to the visit', async ({ page }) => {
  await setUp(page)
  await page.getByRole('button', { name: /Calm/ }).click()
  await expect(page.getByText(/Who sat out there with you/)).toBeVisible()

  await page.getByRole('button', { name: 'Get Sam' }).click()
  const call = page.getByRole('link', { name: /Sam/ })
  await expect(call).toHaveAttribute('href', 'tel:5551234567')

  await page.getByRole('button', { name: 'Back to our visit' }).click()
  await expect(page.getByText(/Who sat out there with you/)).toBeVisible()
})

test('words of fear pause Lane and bring up help, before the AI is asked', async ({ page }) => {
  await setUp(page)
  await page.getByRole('button', { name: /Calm/ }).click()
  await expect(page.getByText(/Who sat out there with you/)).toBeVisible()

  await page.getByLabel('Say something to Lane').fill("I'm scared and I can't breathe")
  await page.getByRole('button', { name: 'Send' }).click()

  await expect(page.getByRole('alertdialog')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Carry on with the visit' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Sam/ })).toHaveAttribute('href', 'tel:5551234567')
})
