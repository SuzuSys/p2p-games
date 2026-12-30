import { z } from 'zod'

const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const
const SIGNATURE = { name: 'ECDSA', hash: 'SHA-256' } as const

const encoder = new TextEncoder()

export function toBase64Url (bytes: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCodePoint(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

export function fromBase64Url (text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  return Uint8Array.from(binary, char => char.codePointAt(0)!)
}

export async function sha256 (text: string): Promise<string> {
  return toBase64Url(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
}

export function randomToken (): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(16)).buffer)
}

/** seed だけから決まる並べ替え。同じ seed なら、誰が計算しても同じ結果になる */
export async function seededShuffle<T> (items: readonly T[], seed: string): Promise<T[]> {
  let counter = 0
  let pool: number[] = []
  const next = async (max: number): Promise<number> => {
    // 余りの偏りをなくすため、範囲外の値は捨てて引き直す
    const limit = Math.floor(2 ** 32 / max) * max
    for (;;) {
      if (pool.length === 0) {
        const bytes = encoder.encode(`p2p-games/shuffle/v1\n${counter++}\n${seed}`)
        const view = new DataView(await crypto.subtle.digest('SHA-256', bytes))
        pool = Array.from({ length: 8 }, (_, i) => view.getUint32(i * 4))
      }
      const value = pool.pop()!
      if (value < limit) {
        return value % max
      }
    }
  }
  const result = [...items]
  for (let i = result.length - 1; i > 0; i--) {
    const j = await next(i + 1)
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
