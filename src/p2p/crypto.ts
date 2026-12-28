import { z } from 'zod'

const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const
const SIGNATURE = { name: 'ECDSA', hash: 'SHA-256' } as const

const encoder = new TextEncoder()

function toBase64Url (bytes: ArrayBuffer): string {
  return btoa(String.fromCodePoint(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

function fromBase64Url (text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  return Uint8Array.from(binary, char => char.codePointAt(0)!)
}

export async function sha256 (text: string): Promise<string> {
  return toBase64Url(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
}

export function randomToken (): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(16)).buffer)
}

/** 0 以上 max 未満の、偏りのない乱数 */
export function randomInt (max: number): number {
  const limit = Math.floor(2 ** 32 / max) * max
  for (;;) {
    const value = crypto.getRandomValues(new Uint32Array(1))[0]!
    if (value < limit) {
      return value % max
    }
  }
}

export function shuffle<T> (items: readonly T[]): T[] {
  const result = [...items]
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    const item = result[i]!
    result[i] = result[j]!
    result[j] = item
  }
  return result
}

/** 参加者本人であることを示す鍵 */
export interface Identity {
  publicKey: string
  sign: (text: string) => Promise<string>
}

const storedKeySchema = z.object({ x: z.string(), y: z.string(), d: z.string() })

function publicJwk (x: string, y: string): JsonWebKey {
  return { kty: 'EC', crv: 'P-256', x, y }
}

/** 保存しておき、importIdentity で復元できる鍵を作る */
export async function generateStoredKey (): Promise<string> {
  const { privateKey } = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x, y, d } = await crypto.subtle.exportKey('jwk', privateKey)
  return JSON.stringify({ x, y, d })
}

export async function importIdentity (storedKey: string): Promise<Identity> {
  const { x, y, d } = storedKeySchema.parse(JSON.parse(storedKey))
  const key = await crypto.subtle.importKey('jwk', { ...publicJwk(x, y), d }, ALGORITHM, false, ['sign'])
  return {
    publicKey: `${x}.${y}`,
    sign: async text => toBase64Url(await crypto.subtle.sign(SIGNATURE, key, encoder.encode(text))),
  }
}

/** 署名が正しいか。鍵や署名の形式が不正な場合も false */
export async function verifySignature (publicKey: string, text: string, signature: string): Promise<boolean> {
  try {
    const [x, y] = publicKey.split('.')
    const key = await crypto.subtle.importKey('jwk', publicJwk(x!, y!), ALGORITHM, false, ['verify'])
    return await crypto.subtle.verify(SIGNATURE, key, fromBase64Url(signature), encoder.encode(text))
  } catch {
    return false
  }
}
