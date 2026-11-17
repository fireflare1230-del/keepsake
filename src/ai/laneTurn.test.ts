// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  BREATHER_MESSAGE,
  DISTRESS_LEVELS,
  LANE_TURN_JSON_SCHEMA,
  LaneTurnSchema,
  SRT_PHASES,
  STOP_REPLY,
  TRACKS,
  breatherTurn,
  parseLaneTurn,
  serializeLaneTurn,
  type LaneTurn,
} from './laneTurn'
import { VISIT_SUMMARY_JSON_SCHEMA } from './visitSummary'

const FORBIDDEN = [
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'multipleOf',
  'maxItems',
  'minItems',
]

function walk(node: unknown, path: string, problems: string[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, i) => walk(item, `${path}[${i}]`, problems))
    return
  }
  if (!node || typeof node !== 'object') return
  const obj = node as Record<string, unknown>
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN.includes(key)) problems.push(`${path}: forbidden keyword ${key}`)
  }
  if (obj.type === 'object') {
    if (obj.additionalProperties !== false) problems.push(`${path}: additionalProperties`)
    const props = Object.keys((obj.properties ?? {}) as object).sort()
    const required = [...((obj.required ?? []) as string[])].sort()
    if (JSON.stringify(props) !== JSON.stringify(required)) problems.push(`${path}: required`)
  }
  if (Array.isArray(obj.enum)) {
    for (const value of obj.enum) {
      if (typeof value !== 'string' && typeof value !== 'number') problems.push(`${path}: enum`)
    }
  }
  for (const [key, value] of Object.entries(obj)) {
    // Property names are not keywords, so only recurse into their values.
    if (key === 'properties' && value && typeof value === 'object') {
      for (const [name, child] of Object.entries(value)) walk(child, `${path}.${name}`, problems)
    } else {
      walk(value, `${path}.${key}`, problems)
    }
  }
}

function validRaw(): Record<string, unknown> {
  return {
    track: 'reminiscence',
    distress: { level: 'none', reason: null },
    memoryTopic: 'the truck',
    srt: null,
    message: 'That sounds lovely, Walt. What did the cab smell like?',
    quickReplies: ['Like coffee', 'Like diesel', "I'm not sure", "I'd like to stop"],
    engagementSignal: 4,
  }
}

function withChanges(changes: Record<string, unknown>): Record<string, unknown> {
  return { ...validRaw(), ...changes }
}

describe('JSON schemas sent to the AI service', () => {
  it.each([
    ['LANE_TURN_JSON_SCHEMA', LANE_TURN_JSON_SCHEMA],
    ['VISIT_SUMMARY_JSON_SCHEMA', VISIT_SUMMARY_JSON_SCHEMA],
  ])('%s only uses supported features', (_name, schema) => {
    const problems: string[] = []
    walk(schema, 'root', problems)
    expect(problems).toEqual([])
  })

  it('the lint walker does catch a bad schema', () => {
    const problems: string[] = []
    walk({ type: 'object', properties: { a: { type: 'string', maxLength: 3 } } }, 'root', problems)
    expect(problems.length).toBeGreaterThan(0)
  })
})

describe('JSON schema and zod schema agree', () => {
  const props = LANE_TURN_JSON_SCHEMA.properties
  it('has the same top-level property names as a parsed turn', () => {
    const parsed = parseLaneTurn(validRaw())
    expect(Object.keys(props).sort()).toEqual(Object.keys(parsed).sort())
  })

  it('has the same enums', () => {
    expect(props.track.enum).toEqual([...TRACKS])
    expect(props.distress.properties.level.enum).toEqual([...DISTRESS_LEVELS])
    const srt = props.srt.anyOf[0] as { properties: { phase: { enum: string[] } } }
    expect(srt.properties.phase.enum).toEqual([...SRT_PHASES])
    expect(props.engagementSignal.enum).toEqual([1, 2, 3, 4, 5])
  })
})

describe('parseLaneTurn', () => {
  it('accepts a valid turn unchanged', () => {
    expect(parseLaneTurn(validRaw())).toEqual(validRaw())
  })

  describe('quick replies', () => {
    const replies = (list: unknown) => parseLaneTurn(withChanges({ quickReplies: list })).quickReplies

    it('adds a missing stop reply as the last reply', () => {
      expect(replies(['Yes', 'No', 'Maybe'])).toEqual(['Yes', 'No', 'Maybe', STOP_REPLY])
    })

    it('does not keep a differently-cased duplicate of the stop reply', () => {
      const result = replies(['Yes', 'No', "i'd like to stop"])
      expect(result.filter((r) => r.toLowerCase() === STOP_REPLY.toLowerCase())).toHaveLength(1)
      expect(result[result.length - 1]).toBe(STOP_REPLY)
    })

    it('cuts six replies to four with the stop reply last', () => {
      const result = replies(['A', 'B', 'C', 'D', 'E', STOP_REPLY])
      expect(result).toEqual(['A', 'B', 'C', STOP_REPLY])
    })

    it('removes case-insensitive duplicates', () => {
      const result = replies(['Yes', 'yes', 'YES', 'No', STOP_REPLY])
      expect(result).toEqual(['Yes', 'No', STOP_REPLY])
    })

    it('drops a reply over 40 characters', () => {
      const long = 'x'.repeat(41)
      const result = replies(['Yes', long, 'No', STOP_REPLY])
      expect(result).not.toContain(long)
      expect(result).toEqual(['Yes', 'No', STOP_REPLY])
    })

    it('pads gently when fewer than two usable replies remain', () => {
      const result = replies(['Yes', 'x'.repeat(50)])
      expect(result).toHaveLength(3)
      expect(result[0]).toBe('Yes')
      expect(result[result.length - 1]).toBe(STOP_REPLY)
    })

    it('still gives three valid replies for an empty list', () => {
      expect(replies([])).toHaveLength(3)
    })

    it.each([null, 'Yes', 42, { a: 1 }, undefined])('handles non-array %s', (value) => {
      const result = replies(value)
      expect(result).toHaveLength(3)
      expect(result[2]).toBe(STOP_REPLY)
    })

    it('always returns 3 or 4 replies of at most 40 characters', () => {
      const inputs: unknown[] = [
        [],
        ['A'],
        ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
        ['x'.repeat(41), 'y'.repeat(60)],
        [STOP_REPLY],
        [' ', '', 'Ok'],
      ]
      for (const input of inputs) {
        const result = replies(input)
        expect(result.length).toBeGreaterThanOrEqual(3)
        expect(result.length).toBeLessThanOrEqual(4)
        for (const reply of result) expect(reply.length).toBeLessThanOrEqual(40)
        expect(result[result.length - 1]).toBe(STOP_REPLY)
      }
    })
  })

  describe('message', () => {
    const message = (text: unknown) => parseLaneTurn(withChanges({ message: text })).message

    it('collapses surrounding and double whitespace', () => {
      expect(message('  Hello   there,\n Walt.  ')).toBe('Hello there, Walt.')
    })

    it('removes markdown markers', () => {
      expect(message('**Hello** _Walt_, `welcome`.')).toBe('Hello Walt, welcome.')
      expect(message('# A heading here')).toBe('A heading here')
    })

    it('cuts a long multi-sentence message back to whole sentences', () => {
      const original = Array.from({ length: 12 }, (_, i) => `This is sentence number ${i + 1} today.`)
        .join('  ')
      const tidied = original.replace(/\s+/g, ' ').trim()
      expect(tidied.length).toBeGreaterThan(280)
      const result = message(original)
      expect(result.length).toBeLessThanOrEqual(280)
      expect(result).toMatch(/[.!?]$/)
      expect(tidied.startsWith(result)).toBe(true)
      expect(result.length).toBeGreaterThan(0)
    })

    it('rejects a single 400 character sentence', () => {
      expect(() => message(`${'a'.repeat(399)}.`)).toThrow()
    })
  })

  describe('rejections', () => {
    it.each([
      ['null', null],
      ['a string', 'hello'],
      ['an array', [validRaw()]],
      ['missing message', (() => {
        const r = validRaw()
        delete r.message
        return r
      })()],
      ['empty message', withChanges({ message: '' })],
      ['blank message', withChanges({ message: '   ' })],
      ['unknown track', withChanges({ track: 'quiz' })],
      ['unknown distress level', withChanges({ distress: { level: 'severe', reason: null } })],
      ['engagement 0', withChanges({ engagementSignal: 0 })],
      ['engagement 6', withChanges({ engagementSignal: 6 })],
      ['engagement 2.5', withChanges({ engagementSignal: 2.5 })],
      ['srt empty targetId', withChanges({ srt: { targetId: '', phase: 'cue', expected: 'x' } })],
      ['srt unknown phase', withChanges({ srt: { targetId: 't1', phase: 'test', expected: 'x' } })],
    ])('throws for %s', (_name, raw) => {
      expect(() => parseLaneTurn(raw)).toThrow()
    })
  })

  describe('distress reason', () => {
    const distress = (level: string, reason: unknown) =>
      parseLaneTurn(withChanges({ distress: { level, reason } })).distress

    it('is forced to null when level is none', () => {
      expect(distress('none', 'Seemed sad')).toEqual({ level: 'none', reason: null })
    })

    it.each(['mild', 'high'])('is kept and trimmed when level is %s', (level) => {
      expect(distress(level, '  Seemed worried  ')).toEqual({ level, reason: 'Seemed worried' })
    })

    it('becomes null when blank', () => {
      expect(distress('mild', '   ')).toEqual({ level: 'mild', reason: null })
    })
  })

  describe('memoryTopic', () => {
    it('turns a blank string into null', () => {
      expect(parseLaneTurn(withChanges({ memoryTopic: '   ' })).memoryTopic).toBeNull()
    })

    it.each([42, undefined, { a: 1 }, ['x']])('turns non-string %s into null', (value) => {
      expect(parseLaneTurn(withChanges({ memoryTopic: value })).memoryTopic).toBeNull()
    })
  })

  it('keeps a valid srt object as is', () => {
    const srt = { targetId: 'photo-1', phase: 'recall', expected: 'Walt drove for 40 years' }
    expect(parseLaneTurn(withChanges({ srt })).srt).toEqual(srt)
  })
})

describe('serializeLaneTurn', () => {
  const turn = (): LaneTurn => parseLaneTurn(withChanges({
    srt: { targetId: 'photo-1', phase: 'cue', expected: 'the truck' },
  }))

  it('is deterministic regardless of key insertion order', () => {
    const a = turn()
    const b = {
      engagementSignal: a.engagementSignal,
      quickReplies: a.quickReplies,
      message: a.message,
      srt: a.srt && { expected: a.srt.expected, phase: a.srt.phase, targetId: a.srt.targetId },
      memoryTopic: a.memoryTopic,
      distress: { reason: a.distress.reason, level: a.distress.level },
      track: a.track,
    } as LaneTurn
    expect(serializeLaneTurn(b)).toBe(serializeLaneTurn(a))
  })

  it('round-trips through parseLaneTurn', () => {
    const t = turn()
    expect(parseLaneTurn(JSON.parse(serializeLaneTurn(t)))).toEqual(t)
  })

  it('writes keys in the documented order', () => {
    const keys = Object.keys(JSON.parse(serializeLaneTurn(turn())) as object)
    expect(keys).toEqual([
      'track',
      'distress',
      'memoryTopic',
      'srt',
      'message',
      'quickReplies',
      'engagementSignal',
    ])
    const text = serializeLaneTurn(turn())
    const positions = keys.map((k) => text.indexOf(`"${k}":`))
    expect([...positions].sort((x, y) => x - y)).toEqual(positions)
  })
})

describe('breatherTurn', () => {
  it('is a valid turn with the stop reply and no distress', () => {
    const turn = breatherTurn()
    expect(() => LaneTurnSchema.parse(turn)).not.toThrow()
    expect(turn.quickReplies).toContain(STOP_REPLY)
    expect(turn.distress.level).toBe('none')
    expect(turn.message).toBe(BREATHER_MESSAGE)
  })

  it('returns a fresh object each call', () => {
    const first = breatherTurn()
    first.message = 'changed'
    first.quickReplies.push('extra')
    first.distress.level = 'high'
    const second = breatherTurn()
    expect(second.message).toBe(BREATHER_MESSAGE)
    expect(second.quickReplies).not.toContain('extra')
    expect(second.distress.level).toBe('none')
  })
})
