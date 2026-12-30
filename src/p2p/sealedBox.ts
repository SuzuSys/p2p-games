import { z } from 'zod'
import { fromBase64Url, toBase64Url } from './crypto'

/**
 * 受取人だけが読める形で値を送る。
 *
 * 双方の鍵から共有の鍵を作り(ECDH)、AES-GCM で暗号化する。
 */

const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const
const IV_BYTES = 12

const encoder = new TextEncoder()
const privateKeySchema = z.object({ x: z.string(), y: z.string(), d: z.string() })

export interface BoxKey {
  /** 全員に共有する */
  publicKey: string
  /** 保存しておくための文字列 */
  privateKey: string
}

export async function generateBoxKey (): Promise<BoxKey> {
  const pair = await crypto.subtle.generateKey(CURVE, true, ['deriveBits'])
  const { x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey)
  return { publicKey: `${x}.${y}`, privateKey: JSON.stringify({ x, y, d }) }
}

/** context には、送り手・受取人・用途を含める。別の場面に流用された箱は開かない */
async function sharedKey (myPrivateKey: string, theirPublicKey: string, context: string): Promise<CryptoKey> {
  const mine = privateKeySchema.parse(JSON.parse(myPrivateKey))
  const [x, y] = theirPublicKey.split('.')
  const [own, their] = await Promise.all([
    crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', ...mine }, CURVE, false, ['deriveBits']),
    crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x, y }, CURVE, false, []),
  ])
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: their }, own, 256)
  const material = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: encoder.encode(`p2p-games/box/v1\n${context}`) },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function sealBox (text: string, myPrivateKey: string, theirPublicKey: string, context: string): Promise<string> {
  const key = await sharedKey(myPrivateKey, theirPublicKey, context)
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(text))
  return `${toBase64Url(iv)}.${toBase64Url(sealed)}`
}

/** 改ざんされているか、自分宛てでなければ null */
export async function openBox (box: string, myPrivateKey: string, theirPublicKey: string, context: string): Promise<string | null> {
  try {
    const [iv, sealed] = box.split('.')
    const key = await sharedKey(myPrivateKey, theirPublicKey, context)
    const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(iv!) }, key, fromBase64Url(sealed!))
    return new TextDecoder().decode(text)
  } catch {
    return null
  }
}
