/**
 * Encryption at rest, using the browser's built-in WebCrypto.
 *
 * How it works, in plain words:
 *  1. A random 256-bit "data key" encrypts every record (AES-GCM).
 *  2. The caretaker's PIN or passphrase is stretched with PBKDF2 into a
 *     second key, which locks ("wraps") the data key.
 *  3. Only the wrapped data key and the salt are stored. The PIN is never
 *     stored anywhere, and the unlocked data key lives only in memory.
 *
 * Changing the PIN re-wraps the data key; the records are not touched.
 *
 * What this protects: someone casually opening the browser on a shared
 * device. What it does not protect: malware, a malicious browser extension,
 * or a determined attacker who copies the data and guesses a short PIN.
 */

/** OWASP's current guidance for PBKDF2-HMAC-SHA256. The floor is 310,000. */
export const KDF_ITERATIONS = 600_000
export const MIN_KDF_ITERATIONS = 310_000

export interface SealedBox {
  v: 1
  iv: Uint8Array<ArrayBuffer>
  ct: Uint8Array<ArrayBuffer>
}

export interface KdfParams {
  name: 'PBKDF2'
  hash: 'SHA-256'
  iterations: number
  salt: Uint8Array<ArrayBuffer>
}

export interface VaultMeta {
  v: 1
  kdf: KdfParams
  /** The data key, encrypted with the key derived from the passphrase. */
  wrappedKey: SealedBox
  createdAt: string
}

export class WrongPassphraseError extends Error {
  constructor() {
    super('That PIN or passphrase did not unlock the data.')
    this.name = 'WrongPassphraseError'
  }
}

export class CryptoUnavailableError extends Error {
  constructor() {
    super('This browser cannot encrypt data here. Keepsake needs https or localhost.')
    this.name = 'CryptoUnavailableError'
  }
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const WRAP_AAD = 'keepsake:data-key'

function subtle(): SubtleCrypto {
  if (typeof crypto === 'undefined' || !crypto.subtle) throw new CryptoUnavailableError()
  return crypto.subtle
}

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(length))
}

/** Unicode-normalize so the same passphrase typed on two keyboards matches. */
function passphraseBytes(passphrase: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(passphrase.normalize('NFKC'))
}

export function newKdfParams(iterations = KDF_ITERATIONS): KdfParams {
  return { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: randomBytes(16) }
}

/** Stretch a PIN/passphrase into an AES-GCM key. Slow on purpose. */
export async function deriveKey(passphrase: string, kdf: KdfParams): Promise<CryptoKey> {
  const material = await subtle().importKey('raw', passphraseBytes(passphrase), 'PBKDF2', false, [
    'deriveKey',
  ])
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: kdf.hash, salt: kdf.salt, iterations: kdf.iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

/**
 * Encrypt bytes. `aad` ("additional data") ties the ciphertext to where it
 * is stored, so one record's ciphertext cannot be pasted over another's.
 */
export async function seal(
  key: CryptoKey,
  bytes: Uint8Array<ArrayBuffer>,
  aad = ''
): Promise<SealedBox> {
  const iv = randomBytes(12)
  const ct = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(aad) },
    key,
    bytes
  )
  return { v: 1, iv, ct: new Uint8Array(ct) }
}

/** Decrypt bytes. Throws if the key is wrong or the data was altered. */
export async function open(
  key: CryptoKey,
  box: SealedBox,
  aad = ''
): Promise<Uint8Array<ArrayBuffer>> {
  const plain = await subtle().decrypt(
    { name: 'AES-GCM', iv: box.iv, additionalData: encoder.encode(aad) },
    key,
    box.ct
  )
  return new Uint8Array(plain)
}

export async function sealJson(key: CryptoKey, value: unknown, aad = ''): Promise<SealedBox> {
  return seal(key, encoder.encode(JSON.stringify(value)), aad)
}

export async function openJson(key: CryptoKey, box: SealedBox, aad = ''): Promise<unknown> {
  return JSON.parse(decoder.decode(await open(key, box, aad)))
}

async function importDataKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  // Not extractable: once imported, page code cannot read the key back out.
  return subtle().importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

/** Make a brand-new vault locked by this passphrase. */
export async function createVault(
  passphrase: string,
  iterations = KDF_ITERATIONS
): Promise<{ meta: VaultMeta; key: CryptoKey }> {
  const kdf = newKdfParams(iterations)
  const wrappingKey = await deriveKey(passphrase, kdf)
  const raw = randomBytes(32)
  try {
    const wrappedKey = await seal(wrappingKey, raw, WRAP_AAD)
    const key = await importDataKey(raw)
    return { meta: { v: 1, kdf, wrappedKey, createdAt: new Date().toISOString() }, key }
  } finally {
    raw.fill(0)
  }
}

async function unwrapRaw(meta: VaultMeta, passphrase: string): Promise<Uint8Array<ArrayBuffer>> {
  const wrappingKey = await deriveKey(passphrase, meta.kdf)
  try {
    return await open(wrappingKey, meta.wrappedKey, WRAP_AAD)
  } catch {
    throw new WrongPassphraseError()
  }
}

/** Unlock a vault. Throws WrongPassphraseError if the passphrase is wrong. */
export async function unlockVault(meta: VaultMeta, passphrase: string): Promise<CryptoKey> {
  const raw = await unwrapRaw(meta, passphrase)
  try {
    return await importDataKey(raw)
  } finally {
    raw.fill(0)
  }
}

/** Re-lock the same data key under a new passphrase. Records are untouched. */
export async function rewrapVault(
  meta: VaultMeta,
  oldPassphrase: string,
  newPassphrase: string,
  iterations = KDF_ITERATIONS
): Promise<VaultMeta> {
  const raw = await unwrapRaw(meta, oldPassphrase)
  try {
    const kdf = newKdfParams(iterations)
    const wrappedKey = await seal(await deriveKey(newPassphrase, kdf), raw, WRAP_AAD)
    return { v: 1, kdf, wrappedKey, createdAt: meta.createdAt }
  } finally {
    raw.fill(0)
  }
}

/** How strong is this PIN/passphrase? Used for an honest hint in the UI. */
export function passphraseStrength(passphrase: string): 'too-short' | 'pin' | 'passphrase' {
  if (passphrase.length < 4) return 'too-short'
  if (/^\d+$/.test(passphrase) && passphrase.length < 10) return 'pin'
  return passphrase.length >= 10 ? 'passphrase' : 'pin'
}

/* ------------------------------ base64 helpers ---------------------------- */

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}
