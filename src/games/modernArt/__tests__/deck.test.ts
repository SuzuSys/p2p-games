import { beforeAll, describe, expect, it } from 'vitest'
import { encodeValues, lock, Q } from '@/p2p/commutative'
import { CARDS } from '../cards'
import { cardValues, checkCard, findBadStep, openCard, parseDeck, rekeyDeck, shuffleDeck, slotKey } from '../deck'

const secrets = ['a', 'b', 'c']
let decks: string[]

beforeAll(async () => {
  decks = []
  let deck: readonly bigint[] = await cardValues()
  for (const step of [shuffleDeck, rekeyDeck]) {
    for (const secret of secrets) {
      const text = await step(deck, secret)
      decks.push(text)
      deck = parseDeck(text)!
    }
  }
}, 60_000)

const keysOf = (slot: number) => Promise.all(secrets.map(secret => slotKey(secret, slot)))

describe('山札', () => {
  it('カードの値はすべて異なる平方数で、暗号化しても見分けられる性質が残らない', async () => {
    const values = await cardValues()
    expect(new Set(values).size).toBe(CARDS.length)
    for (const value of values) {
      expect(lock(value, Q)).toBe(1n)
    }
  })

  it('全員分の鍵で開くと、全カードが1回ずつ、並べ替えられて現れる', async () => {
    const deck = parseDeck(decks.at(-1)!)!
    const cards = await Promise.all(deck.map(async (value, slot) => openCard(value, await keysOf(slot))))
    const sorted = CARDS.map((_, card) => card)
    expect(cards).not.toEqual(sorted)
    expect(cards.toSorted((a, b) => a! - b!)).toEqual(sorted)
  })

  it('鍵が1つでも欠けるか違えば開けない', async () => {
    const [locked] = parseDeck(decks.at(-1)!)!
    const keys = await keysOf(0)
    expect(await openCard(locked!, keys)).not.toBeNull()
    for (const i of secrets.keys()) {
      expect(await openCard(locked!, keys.toSpliced(i, 1))).toBeNull()
    }
    expect(await openCard(locked!, [keys[0]!, keys[1]!, await slotKey('c', 1)])).toBeNull()
    expect(await openCard(locked!, [keys[0]!, keys[1]!, '?'])).toBeNull()
  })

  it('実際と違うカードや鍵は、照合に通らない', async () => {
    const [locked] = parseDeck(decks.at(-1)!)!
    const keys = await keysOf(0)
    const card = (await openCard(locked!, keys))!
    expect(await checkCard(locked!, card, keys)).toBe(true)
    expect(await checkCard(locked!, (card + 1) % CARDS.length, keys)).toBe(false)
    expect(await checkCard(locked!, card, [...keys.slice(1), keys[1]!])).toBe(false)
    expect(await checkCard(locked!, 999, keys)).toBe(false)
  })
})

describe('終了後の検証', () => {
  it('正しい手順は検証に通る', async () => {
    expect(await findBadStep(decks, secrets)).toBeNull()
  })

  it.each([0, 1, 2, 3, 4, 5])('手順 %i での差し替えを検知する', async step => {
    // 1枚だけ、別の正しい形の値に置き換える
    const deck = [...parseDeck(decks[step]!)!]
    deck[7] = lock(deck[7]!, 3n)
    expect(await findBadStep(decks.with(step, encodeValues(deck)), secrets)).toBe(step)
  })

  it('並べ替えだけのごまかしと、違う秘密の公開を検知する', async () => {
    const deck = [...parseDeck(decks[1]!)!]
    ;[deck[0], deck[1]] = [deck[1]!, deck[0]!]
    expect(await findBadStep(decks.with(1, encodeValues(deck)), secrets)).toBe(1)
    expect(await findBadStep(decks, ['a', 'x', 'c'])).toBe(1)
  })
})
