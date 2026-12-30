import { EncryptionKey } from 'mental-poker-toolkit'
import { fromBase64Url, sha256, toBase64Url } from './crypto'

/**
 * かける順番と外す順番が違ってもよい暗号(SRA)。値 m に鍵 k をかけると m^k mod P になる。
 *
 * P は RFC 3526 の 1536 ビットの素数で、(P-1)/2 も素数。平方数だけを暗号化すれば、暗号化しても
 * 変わらない性質(平方剰余かどうかなど)が全ての値で同じになり、暗号文から元の値を見分けられない。
 * mental-poker-toolkit の鍵生成が作る素数にはこの保証がないため、計算だけを利用する。
 */
export const P = BigInt(`0x${[
  'ffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b139b22514a08798e3404dd',
  'ef9519b3cd3a431b302b0a6df25f14374fe1356d6d51c245e485b576625e7ec6f44c42e9a637ed6b0bff5cb6f406b7ed',
  'ee386bfb5a899fa5ae9f24117c4b1fe649286651ece45b3dc2007cb8a163bf0598da48361c55d39a69163fa8fd24cf5f',
  '83655d23dca3ad961c62f356208552bb9ed529077096966d670c354e4abc9804f1746c08ca237327ffffffffffffffff',
].join('')}`)
/** 平方数全体の個数。素数 */
export const Q = (P - 1n) / 2n

const ELEMENT_BYTES = 192
/** 1つの値を文字列にしたときの長さ */
const ELEMENT_LENGTH = ELEMENT_BYTES / 3 * 4

function toBigInt (bytes: Uint8Array): bigint {
  let hex = ''
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return BigInt(`0x${hex}`)
}

function power (base: bigint, exponent: bigint, modulus: bigint): bigint {
  return new EncryptionKey(exponent, modulus).encrypt(base)
}

/** 値に鍵をかける */
export function lock (value: bigint, key: bigint): bigint {
  return power(value, key, P)
}

/** かけた鍵をまとめて外すための鍵 */
export function inverseOf (keys: readonly bigint[]): bigint {
  const product = keys.reduce((result, key) => result * key % Q, 1n)
  // Q は素数なので、フェルマーの小定理で逆数が求まる
  return power(product, Q - 2n, Q)
}

/** 鍵を2つ続けてかけるのと同じ働きをする1つの鍵 */
export function combine (a: bigint, b: bigint): bigint {
  return a * b % Q
}

/** 秘密と用途の名前から、毎回同じ鍵を作る */
export async function deriveKey (secret: string, label: string): Promise<string> {
  return sha256(`p2p-games/key/v1\n${label}\n${secret}`)
}

/** 形式が正しくなければ null */
export function parseKey (text: string): bigint | null {
  if (!/^[\w-]{43}$/.test(text)) {
    return null
  }
  const key = toBigInt(fromBase64Url(text))
  return key > 1n ? key : null
}

/** 名前から決まる平方数。値どうしの関係(指数)は誰にも分からない */
export async function hashToSquare (name: string): Promise<bigint> {
  // P より十分に長くして、余りの偏りをなくす
  const parts = await Promise.all(Array.from({ length: 8 }, (_, i) => sha256(`p2p-games/square/v1\n${i}\n${name}`)))
  const value = parts.reduce((result, part) => (result << 256n) + toBigInt(fromBase64Url(part)), 0n) % P
  return value * value % P
}

export function encodeValues (values: readonly bigint[]): string {
  return values.map(value => {
    const hex = value.toString(16).padStart(ELEMENT_BYTES * 2, '0')
    return toBase64Url(Uint8Array.from({ length: ELEMENT_BYTES }, (_, i) => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)))
  }).join('')
}

/** 個数や範囲が正しくないか、重複があれば null */
export function decodeValues (text: string, count: number): bigint[] | null {
  if (text.length !== count * ELEMENT_LENGTH || !/^[\w-]*$/.test(text)) {
    return null
  }
  const values = Array.from({ length: count }, (_, i) =>
    toBigInt(fromBase64Url(text.slice(i * ELEMENT_LENGTH, (i + 1) * ELEMENT_LENGTH))))
  return values.every(value => value > 1n && value < P - 1n) && new Set(values).size === count ? values : null
}

/** 重い計算の合間に、画面の更新や操作に処理を譲る。setTimeout と違い、裏のタブでも遅くならない */
export function pause (): Promise<void> {
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel()
    port1.addEventListener('message', () => {
      port1.close()
      resolve()
    }, { once: true })
    port1.start()
    port2.postMessage(null)
  })
}
