// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  KDF_ITERATIONS,
  MIN_KDF_ITERATIONS,
  WrongPassphraseError,
  createVault,
  deriveKey,
  fromBase64,
  newKdfParams,
  open,
  openJson,
  passphraseStrength,
  rewrapVault,
  seal,
  sealJson,
  toBase64,
  unlockVault,
} from './crypto'

// setup.ts clears browser storage after every test; the node environment has none.
beforeAll(() => {
  if (typeof localStorage === 'undefined') {
    const stub = { clear: () => undefined }
    vi.stubGlobal('localStorage', stub)
    vi.stubGlobal('sessionStorage', stub)
  }
})

const FAST = 1000
const enc = new TextEncoder()
const bytesOf = (text: string): Uint8Array<ArrayBuffer> => enc.encode(text)

async function aesKey(passphrase = 'walt-pass'): Promise<CryptoKey> {
  return deriveKey(passphrase, newKdfParams(FAST))
}

describe('seal and open', () => {
  it('round-trips bytes, including an empty array', async () => {
    const key = await aesKey()
    const box = await seal(key, bytesOf('Walt drove trucks for 40 years'))
    expect(await open(key, box)).toEqual(bytesOf('Walt drove trucks for 40 years'))
    expect(await open(key, await seal(key, new Uint8Array(0)))).toEqual(new Uint8Array(0))
  })

  it('round-trips a nested JSON object', async () => {
    const key = await aesKey()
    const value = { name: 'Walt', age: 84, story: { job: 'truck driver', roads: ['I-80', 'I-90'] } }
    const box = await sealJson(key, value, 'profile:walt')
    expect(await openJson(key, box, 'profile:walt')).toEqual(value)
  })

  it('uses a fresh 12-byte IV every time', async () => {
    const key = await aesKey()
    const a = await seal(key, bytesOf('same'))
    const b = await seal(key, bytesOf('same'))
    expect(a.iv).toHaveLength(12)
    expect(b.iv).toHaveLength(12)
    expect(toBase64(a.iv)).not.toBe(toBase64(b.iv))
    expect(toBase64(a.ct)).not.toBe(toBase64(b.ct))
  })

  it('rejects the wrong key', async () => {
    const box = await seal(await aesKey('one'), bytesOf('secret'))
    await expect(open(await aesKey('two'), box)).rejects.toThrow()
  })

  it('rejects tampered ciphertext', async () => {
    const key = await aesKey()
    const box = await seal(key, bytesOf('secret'))
    const ct = new Uint8Array(box.ct)
    ct[0] = ct[0]! ^ 0xff
    await expect(open(key, { ...box, ct })).rejects.toThrow()
  })

  it('rejects the wrong additional data', async () => {
    const key = await aesKey()
    const box = await seal(key, bytesOf('secret'), 'visit:1')
    await expect(open(key, box, 'visit:2')).rejects.toThrow()
    await expect(open(key, box)).rejects.toThrow()
  })
})

describe('vaults', () => {
  it('unlocks to a key that opens data sealed with the created key', async () => {
    const { meta, key } = await createVault('walt-1940', FAST)
    const box = await sealJson(key, { apiKey: 'sk-ant-test-not-real' }, 'settings:app')
    const unlocked = await unlockVault(meta, 'walt-1940')
    expect(await openJson(unlocked, box, 'settings:app')).toEqual({
      apiKey: 'sk-ant-test-not-real',
    })
  })

  it('throws WrongPassphraseError for a wrong passphrase', async () => {
    const { meta } = await createVault('walt-1940', FAST)
    await expect(unlockVault(meta, 'nope')).rejects.toBeInstanceOf(WrongPassphraseError)
    await expect(unlockVault(meta, '')).rejects.toBeInstanceOf(WrongPassphraseError)
  })

  it('uses a random 16-byte salt per vault and never exposes the passphrase or key', async () => {
    const passphrase = 'correct horse battery'
    const a = await createVault(passphrase, FAST)
    const b = await createVault(passphrase, FAST)
    expect(a.meta.kdf.salt).toHaveLength(16)
    expect(toBase64(a.meta.kdf.salt)).not.toBe(toBase64(b.meta.kdf.salt))
    expect(toBase64(a.meta.wrappedKey.ct)).not.toBe(toBase64(b.meta.wrappedKey.ct))
    const dump = JSON.stringify({
      ...a.meta,
      kdf: { ...a.meta.kdf, salt: toBase64(a.meta.kdf.salt) },
      wrappedKey: {
        iv: toBase64(a.meta.wrappedKey.iv),
        ct: toBase64(a.meta.wrappedKey.ct),
      },
    })
    expect(dump).not.toContain(passphrase)
    expect(dump).not.toContain(toBase64(bytesOf(passphrase)))
    expect(a.key.extractable).toBe(false)
    expect((await unlockVault(a.meta, passphrase)).extractable).toBe(false)
  })

  it('treats composed and decomposed unicode passphrases as the same', async () => {
    const { meta } = await createVault('café', FAST)
    await expect(unlockVault(meta, 'café')).resolves.toBeDefined()
  })

  it('records the iterations it was given', async () => {
    const { meta } = await createVault('abcd', FAST)
    expect(meta.kdf).toMatchObject({ name: 'PBKDF2', hash: 'SHA-256', iterations: FAST })
  })
})

describe('rewrapVault', () => {
  it('switches passphrases, keeps old data readable and keeps createdAt', async () => {
    const { meta, key } = await createVault('old-pass', FAST)
    const box = await sealJson(key, { hello: 'Walt' }, 'x')
    const next = await rewrapVault(meta, 'old-pass', 'new-pass', FAST)

    expect(next.createdAt).toBe(meta.createdAt)
    await expect(unlockVault(next, 'old-pass')).rejects.toBeInstanceOf(WrongPassphraseError)
    const unlocked = await unlockVault(next, 'new-pass')
    expect(await openJson(unlocked, box, 'x')).toEqual({ hello: 'Walt' })
  })

  it('throws WrongPassphraseError for a wrong old passphrase', async () => {
    const { meta } = await createVault('old-pass', FAST)
    await expect(rewrapVault(meta, 'bad', 'new-pass', FAST)).rejects.toBeInstanceOf(
      WrongPassphraseError
    )
  })
})

describe('passphraseStrength', () => {
  it.each([
    ['123', 'too-short'],
    ['', 'too-short'],
    ['1234', 'pin'],
    ['123456789', 'pin'],
    ['abc12', 'pin'],
    ['correct horse battery', 'passphrase'],
  ])('rates %j as %s', (input, expected) => {
    expect(passphraseStrength(input)).toBe(expected)
  })
})

describe('base64 helpers', () => {
  it('round-trips an empty array', () => {
    expect(toBase64(new Uint8Array(0))).toBe('')
    expect(fromBase64('')).toEqual(new Uint8Array(0))
  })

  it('round-trips a large random array', () => {
    const big = new Uint8Array(150_000)
    for (let i = 0; i < big.length; i += 65_536) {
      crypto.getRandomValues(big.subarray(i, Math.min(i + 65_536, big.length)))
    }
    expect(fromBase64(toBase64(big))).toEqual(big)
  })

  it('throws on text that is not base64', () => {
    expect(() => fromBase64('***not base64***')).toThrow()
  })
})

describe('constants', () => {
  it('meet the spec floor and are used by default', async () => {
    expect(MIN_KDF_ITERATIONS).toBeGreaterThanOrEqual(310_000)
    expect(KDF_ITERATIONS).toBeGreaterThanOrEqual(MIN_KDF_ITERATIONS)
    const { meta } = await createVault('x')
    expect(meta.kdf.iterations).toBe(KDF_ITERATIONS)
  })
})
