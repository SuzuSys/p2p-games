import {
  combine, decodeValues, deriveKey, encodeValues, hashToSquare, inverseOf, lock, parseKey, pause,
} from '@/p2p/commutative'
import { seededShuffle } from '@/p2p/crypto'
import { CARDS } from './cards'

/**
 * 誰にも並びが分からない山札(メンタルポーカー)。
 *
 * 1. shuffle: 全員が順番に、全カードに自分の共通の鍵をかけて並べ替える
 * 2. rekey: 全員が順番に、共通の鍵を外し、位置(slot)ごとに別の鍵をかける
 *
 * 完成した山札のカードは、その位置の全員分の鍵がそろったときだけ読める。
 * 鍵と並べ替えは秘密の値1つから決まるので、最後に公開すれば全手順を検証できる。
 */

let values: Promise<bigint[]> | undefined

/** カード番号ごとの、暗号化する前の値 */
export function cardValues (): Promise<bigint[]> {
  values ??= Promise.all(CARDS.map((_, card) => hashToSquare(`modernArt/${card}`)))
  return values
}

/** ログを計算し直すたびに同じ山札を読み直さないための記録 */
const parsedDecks = new Map<string, bigint[] | null>()
const MAX_PARSED_DECKS = 50

export function parseDeck (text: string): readonly bigint[] | null {
  let deck = parsedDecks.get(text)
  if (deck === undefined) {
    deck = decodeValues(text, CARDS.length)
    if (parsedDecks.size >= MAX_PARSED_DECKS) {
      parsedDecks.clear()
    }
    parsedDecks.set(text, deck)
  }
  return deck
}

/** その位置のカードにかける鍵 */
export function slotKey (secret: string, slot: number): Promise<string> {
  return deriveKey(secret, `slot/${slot}`)
}

async function mainKey (secret: string): Promise<bigint> {
  return parseKey(await deriveKey(secret, 'main'))!
}

function order (secret: string): Promise<number[]> {
  return seededShuffle(CARDS.map((_, i) => i), secret)
}

export async function shuffleDeck (deck: readonly bigint[], secret: string): Promise<string> {
  const key = await mainKey(secret)
  const result: bigint[] = []
  for (const from of await order(secret)) {
    result.push(lock(deck[from]!, key))
    await pause()
  }
  return encodeValues(result)
}

export async function rekeyDeck (deck: readonly bigint[], secret: string): Promise<string> {
  const unlock = inverseOf([await mainKey(secret)])
  const result: bigint[] = []
  for (const [slot, value] of deck.entries()) {
    const key = parseKey(await slotKey(secret, slot))!
    // 外すのとかけるのを1回の計算で済ませる
    result.push(lock(value, combine(unlock, key)))
    await pause()
  }
  return encodeValues(result)
}

function parseKeys (keys: readonly string[]): bigint[] | null {
  const parsed = keys.map(key => parseKey(key))
  return parsed.includes(null) ? null : parsed as bigint[]
}

/** 全員分の鍵でカードを読む。鍵か山札が正しくなければ null */
export async function openCard (locked: bigint, keys: readonly string[]): Promise<number | null> {
  const parsed = parseKeys(keys)
  if (!parsed) {
    return null
  }
  const card = (await cardValues()).indexOf(lock(locked, inverseOf(parsed)))
  return card === -1 ? null : card
}

/** ログを計算し直すたびに同じ照合を繰り返さないための記録 */
const checked = new Map<string, Promise<boolean>>()

/** card に全員分の鍵をかけると locked になるか */
export function checkCard (locked: bigint, card: number, keys: readonly string[]): Promise<boolean> {
  const name = JSON.stringify([locked.toString(36), card, keys])
  let result = checked.get(name)
  if (!result) {
    result = (async () => {
      const value = (await cardValues())[card]
      const parsed = parseKeys(keys)
      return value !== undefined && parsed !== null
        && parsed.reduce((current, key) => lock(current, key), value) === locked
    })()
    checked.set(name, result)
  }
  return result
}

/**
 * 公開された秘密で、山札を作った全手順を検証する。
 *
 * decks は、全員の shuffle の結果、全員の rekey の結果の順。正しくない手順があれば、その番号を返す。
 */
export async function findBadStep (decks: readonly string[], secrets: readonly string[]): Promise<number | null> {
  let before: readonly bigint[] = await cardValues()
  for (const [step, text] of decks.entries()) {
    const secret = secrets[step % secrets.length]!
    const after = parseDeck(text)
    if (!after) {
      return step
    }
    const main = await mainKey(secret)
    const from = step < secrets.length ? await order(secret) : null
    for (const [slot, value] of after.entries()) {
      const correct = from
        ? value === lock(before[from[slot]!]!, main)
        // 共通の鍵を外す計算は遅いので、両辺に鍵をかけて比べる
        : lock(value, main) === lock(before[slot]!, parseKey(await slotKey(secret, slot))!)
      if (!correct) {
        return step
      }
      await pause()
    }
    before = after
  }
  return null
}
