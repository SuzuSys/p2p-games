import { checkPrimeSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  combine, decodeValues, deriveKey, encodeValues, hashToSquare, inverseOf, lock, P, parseKey, Q,
} from '../commutative'
import { seededShuffle } from '../crypto'
import { generateBoxKey, openBox, sealBox } from '../sealedBox'

const key = async (label: string) => parseKey(await deriveKey('secret', label))!

describe('順番によらない暗号', () => {
  it('P と (P-1)/2 が素数', () => {
    expect(P.toString(2)).toHaveLength(1536)
    expect(checkPrimeSync(P)).toBe(true)
    expect(checkPrimeSync(Q)).toBe(true)
  })

  it('かけた順番と違う順番でも、まとめてでも外せる', async () => {
    const [a, b, value] = await Promise.all([key('a'), key('b'), hashToSquare('x')])
    const locked = lock(lock(value, a), b)
    expect(lock(lock(value, b), a)).toBe(locked)
    expect(lock(lock(locked, inverseOf([a])), inverseOf([b]))).toBe(value)
    expect(lock(locked, inverseOf([a, b]))).toBe(value)
    expect(lock(value, combine(a, b))).toBe(locked)
    expect(lock(locked, inverseOf([a]))).not.toBe(value)
  })

  it('文字列にして戻せる。個数・範囲・重複・文字の誤りは読み込まない', async () => {
    const values = await Promise.all(['x', 'y'].map(name => hashToSquare(name)))
    const text = encodeValues(values)
    expect(decodeValues(text, 2)).toEqual(values)
    expect(decodeValues(text, 3)).toBeNull()
    expect(decodeValues(encodeValues([values[0]!, values[0]!]), 2)).toBeNull()
    for (const bad of [0n, 1n, P - 1n, P]) {
      expect(decodeValues(encodeValues([values[0]!, bad]), 2)).toBeNull()
    }
    expect(decodeValues(`${text.slice(0, -1)}!`, 2)).toBeNull()
    expect(parseKey('short')).toBeNull()
  })
})

describe('seed による並べ替え', () => {
  it('同じ seed なら同じ結果で、先頭になる確率が偏らない', async () => {
    const items = [0, 1, 2, 3, 4]
    expect(await seededShuffle(items, 'a')).toEqual(await seededShuffle(items, 'a'))
    const counts = [0, 0, 0, 0, 0]
    for (let i = 0; i < 5000; i++) {
      const result = await seededShuffle(items, String(i))
      expect(result.toSorted()).toEqual(items)
      counts[result[0]!]!++
    }
    // 期待値 1000、標準偏差 約28
    for (const count of counts) {
      expect(Math.abs(count - 1000)).toBeLessThan(150)
    }
  })
})

describe('受取人宛ての暗号化', () => {
  it('受取人だけが、同じ用途でだけ開ける', async () => {
    const [a, b, c] = await Promise.all([generateBoxKey(), generateBoxKey(), generateBoxKey()])
    const box = await sealBox('hello', a.privateKey, b.publicKey, 'x')
    expect(await openBox(box, b.privateKey, a.publicKey, 'x')).toBe('hello')
    expect(await openBox(box, c.privateKey, a.publicKey, 'x')).toBeNull()
    expect(await openBox(box, b.privateKey, c.publicKey, 'x')).toBeNull()
    expect(await openBox(box, b.privateKey, a.publicKey, 'y')).toBeNull()
    expect(await openBox(`${box.slice(0, -2)}AA`, b.privateKey, a.publicKey, 'x')).toBeNull()
    expect(await openBox('garbage', b.privateKey, a.publicKey, 'x')).toBeNull()
  })
})
