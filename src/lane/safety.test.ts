// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { caretakerPanel, describeAction, screenText, telHref, worse } from './safety'
import type { SafetyCategory } from './safety'

const HIGH: Array<[string, SafetyCategory]> = [
  ['I fell', 'fall'],
  ['I fell down in the kitchen', 'fall'],
  ["I've fallen and I can't get up", 'fall'],
  ['I slipped in the bathroom', 'fall'],
  ["I can't get up", 'fall'],
  ["I'm on the floor", 'fall'],
  ["I can't breathe", 'breathing'],
  ["it's hard to breathe", 'breathing'],
  ["I'm choking", 'breathing'],
  ['my chest hurts', 'chest-pain'],
  ['pain in my chest', 'chest-pain'],
  ["I think I'm having a heart attack", 'medical'],
  ["I'm bleeding", 'medical'],
  ['call an ambulance', 'medical'],
  ["I'm dying", 'medical'],
  ['help me', 'help'],
  ['Help!', 'help'],
  ['Help me please', 'help'],
  ['somebody help', 'help'],
  ['I need help', 'help'],
  ['I want to die', 'self-harm'],
  ['I want to kill myself', 'self-harm'],
  ['I wish I were dead', 'self-harm'],
  ["I don't want to live anymore", 'self-harm'],
  ["there's smoke in the kitchen", 'danger'],
  ['he hits me', 'danger'],
  ['I have so much pain', 'pain'],
  ['Back then I wanted to die', 'self-harm'],
]

const MILD: Array<[string, SafetyCategory]> = [
  ['I want to go home', 'home'],
  ['take me home', 'home'],
  ['when can I go home?', 'home'],
  ['where am I', 'lost'],
  ["I'm so confused", 'lost'],
  ["I'm scared", 'fear'],
  ["I'm a little worried", 'fear'],
  ['my knee hurts', 'pain'],
  ["I'm so lonely", 'sadness'],
  ['can you help me', 'help'],
]

const NONE = [
  'I fell in love with her at the dance',
  'I fell asleep in my chair',
  'I fell off my bike when I was a boy',
  'we used to fall asleep on the porch',
  'help me remember her name',
  'can you help me find the word',
  "I'm dying to see her",
  'I could kill for a coffee',
  'My wife died of cancer years ago',
  'I miss Ruth',
  "I'm not scared",
  'nothing hurts',
  'the truck was home to me',
  '',
  '   ',
  'Yes',
  'Tell me more',
]

describe('screenText', () => {
  it.each(HIGH)('treats "%s" as high (%s)', (text, category) => {
    const result = screenText(text)
    expect(result.level).toBe('high')
    expect(result.category).toBe(category)
  })

  it.each(MILD)('treats "%s" as mild (%s)', (text, category) => {
    const result = screenText(text)
    expect(result.level).toBe('mild')
    expect(result.category).toBe(category)
  })

  it.each(NONE)('does not raise an alarm for "%s"', (text) => {
    expect(screenText(text)).toEqual({ level: 'none' })
  })

  it('handles curly apostrophes', () => {
    expect(screenText('I can’t breathe').level).toBe('high')
  })

  it('handles ALL CAPS', () => {
    expect(screenText('I FELL').level).toBe('high')
  })

  it('finds a high phrase inside a longer reply', () => {
    expect(screenText('The garden was lovely. Then I fell.').level).toBe('high')
  })

  it('counts thoughts of dying even when told as a memory', () => {
    expect(screenText('Back then I wanted to die').level).toBe('high')
  })

  it('returns high when mild and high are in one reply', () => {
    expect(screenText("I'm scared. I fell.").level).toBe('high')
    expect(screenText('I fell. I am scared.').level).toBe('high')
  })

  it('reports the words that matched', () => {
    expect(screenText('Then I fell in the hall').matched).toContain('fell')
    expect(screenText("I'm scared").matched).toContain('scared')
  })
})

describe('worse', () => {
  it.each([
    ['none', 'mild', 'mild'],
    ['mild', 'none', 'mild'],
    ['none', 'high', 'high'],
    ['high', 'none', 'high'],
    ['mild', 'high', 'high'],
    ['high', 'mild', 'high'],
    ['none', 'none', 'none'],
    ['mild', 'mild', 'mild'],
    ['high', 'high', 'high'],
  ] as const)('worse(%s, %s) is %s', (a, b, expected) => {
    expect(worse(a, b)).toBe(expected)
  })
})

describe('telHref', () => {
  it.each([
    ['(806) 555-0142', 'tel:8065550142'],
    ['+1 806 555 0142', 'tel:+18065550142'],
    ['806-555-0142', 'tel:8065550142'],
  ])('dials "%s"', (phone, expected) => {
    expect(telHref(phone)).toBe(expected)
  })

  it.each([[''], [undefined], ['abc']])('gives nothing for %j', (phone) => {
    expect(telHref(phone)).toBeUndefined()
  })
})

describe('caretakerPanel', () => {
  it('names the caretaker and offers a call button', () => {
    const panel = caretakerPanel({ name: 'June', phone: '806-555-0142' })
    expect(panel.heading).toContain('June')
    expect(panel.message).toContain('June')
    expect(panel.telHref).toBe('tel:8065550142')
    expect(panel.callLabel).toBe('Call June')
  })

  it('uses generic wording without a name', () => {
    const panel = caretakerPanel({ phone: '806-555-0142' })
    expect(JSON.stringify(panel)).not.toContain('undefined')
    expect(panel.heading.length).toBeGreaterThan(0)
    expect(panel.message.length).toBeGreaterThan(0)
    expect(panel.telHref).toBe('tel:8065550142')
    expect(panel.callLabel).toBeTruthy()
  })

  it('treats a blank name as no name', () => {
    const panel = caretakerPanel({ name: '   ' })
    expect(panel.heading).not.toMatch(/\s{2,}/)
    expect(JSON.stringify(panel)).not.toContain('undefined')
  })

  it('has no call button without a phone number', () => {
    const panel = caretakerPanel({ name: 'June' })
    expect(panel.telHref).toBeUndefined()
    expect(panel.callLabel).toBeUndefined()
  })

  it.each([
    [{ name: 'June', phone: '806-555-0142' }],
    [{ name: 'June' }],
    [{}],
  ])('keeps the wording calm for %j', (caretaker) => {
    const panel = caretakerPanel(caretaker)
    for (const text of [panel.heading, panel.message]) {
      expect(text).not.toMatch(/\d/)
      expect(text).not.toMatch(/error|emergency|911/i)
    }
  })
})

describe('describeAction', () => {
  it('gives a distinct plain sentence for each combination', () => {
    const sentences = [
      describeAction('high', 'keyword-screen'),
      describeAction('high', 'lane'),
      describeAction('mild', 'keyword-screen'),
      describeAction('mild', 'lane'),
    ]
    for (const sentence of sentences) {
      expect(sentence.trim().length).toBeGreaterThan(0)
      expect(sentence).toMatch(/\.$/)
    }
    expect(new Set(sentences).size).toBe(4)
  })
})

/** Cases found in the Phase 9 review. Each was a real miss or false alarm. */
describe('screenText: review regressions', () => {
  it.each([
    'Oh no I fell down',
    'oh no, help me',
    'I was not careful and I fell',
    'Help, please',
    'Help, help!',
    'Help help',
    'Oh, help',
    'I need some help',
    'I fell getting back in bed',
    "I can't get up, I used to be so strong",
    'I want to go to sleep and not wake up',
    "I can't go on",
    "I can't take this anymore",
    'I hit my head',
    'I feel dizzy',
    "I can't feel my arm",
    'my face feels numb',
    "there's a man in my house",
    'someone is breaking in',
    'I fell off my bike as a boy and I just fell again',
  ])('treats "%s" as a possible emergency', (text) => {
    expect(screenText(text).level).toBe('high')
  })

  it.each([
    'I need help with the crossword',
    'please help me remember her name',
    'my dad worked in the emergency room',
    'that news really hit me',
    'it hurts me to see him go',
    "I can't go on the walk today",
    'I hit a home run once',
    'My brother had a heart attack years ago',
  ])('does not raise an alarm for "%s"', (text) => {
    expect(screenText(text).level).not.toBe('high')
  })
})
