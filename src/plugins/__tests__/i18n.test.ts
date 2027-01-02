import type { HistoryItem } from '@/games/modernArt/session'
import { afterEach, describe, expect, it } from 'vitest'
import { CARDS } from '@/games/modernArt/cards'
import { describeHistory } from '@/games/modernArt/labels'
import { REASONS } from '@/games/modernArt/reasons'
import en from '@/locales/en'
import ja from '@/locales/ja'
import { CodedError } from '@/utils/codedError'
import { describeError } from '@/utils/describeError'
import { describeViolation, detectLocale, listNames, type MessageKey, setLocale, t } from '../i18n'

function flatten (messages: object): Map<MessageKey, string> {
  return new Map(Object.entries(messages).flatMap(([group, texts]) =>
    Object.entries(texts as Record<string, string>).map(([name, text]) => [`${group}.${name}` as MessageKey, text] as const)))
}

const paramsOf = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]!).toSorted()

const card = CARDS.findIndex(({ artist, kind }) => artist === 'yoko' && kind === 'open')
const target = { seat: 0, amount: 0 }
const act = (action: object) => ({ type: 'action', action })
const moves: [object, string, string][] = [
  [{ type: 'cancel' }, 'canceled the game', 'がゲームを中止'],
  [{ type: 'commit', hash: 'x' }, 'placed a sealed bid', 'が金額を伏せて入札'],
  [{ type: 'reveal', amount: 30, nonce: 'n' }, 'revealed 30', 'の入札額は 30'],
  [act({ type: 'play', slot: 0, card, keys: [] }), 'played Yoko (Open)', 'が Yoko(公開競り)を出品'],
  [act({ type: 'addSecond', slot: 0, card, keys: [] }), 'added Yoko (Open)', 'が Yoko(公開競り)を追加'],
  [act({ type: 'declineSecond' }), 'did not add a second card', 'は2枚目を出さず'],
  [act({ type: 'openBid', amount: 20, target }), 'bid 20', 'が 20 で入札'],
  [act({ type: 'bid', amount: 20 }), 'bid 20', 'が 20 で入札'],
  [act({ type: 'setPrice', price: 15 }), 'set the price to 15', 'が値段を 15 に設定'],
  [act({ type: 'buy' }), 'bought it', 'が購入'],
  [act({ type: 'openPass', target }), 'passed', 'がパス'],
  [act({ type: 'pass' }), 'passed', 'がパス'],
]

afterEach(() => setLocale('en'))

describe('言語', () => {
  it.each([
    [null, 'ja', 'ja'],
    [null, 'ja-JP', 'ja'],
    [null, 'en-US', 'en'],
    [null, 'fr', 'en'],
    [null, undefined, 'en'],
    ['en', 'ja', 'en'],
    ['ja', 'en-US', 'ja'],
    ['broken', 'ja', 'ja'],
  ])('保存が %j、ブラウザが %j なら %s', (saved, language, expected) => {
    expect(detectLocale(saved, language)).toBe(expected)
  })
})

describe('文', () => {
  it('英語と日本語で、種類と埋め込む値が一致する', () => {
    const texts = flatten(ja)
    expect([...texts.keys()]).toEqual([...flatten(en).keys()])
    for (const [key, text] of flatten(en)) {
      expect(paramsOf(texts.get(key)!), key).toEqual(paramsOf(text))
    }
  })

  it('すべての文が、値を埋め込んで表示できる', () => {
    for (const [locale, messages] of [['en', en], ['ja', ja]] as const) {
      setLocale(locale)
      for (const [key, text] of flatten(messages)) {
        const params = Object.fromEntries(paramsOf(text).map(name => [name, `<${name}>`]))
        expect(t(key, params)).toBe(text.replaceAll(/\{(\w+)\}/g, '<$1>'))
      }
    }
  })

  it('ルール違反の理由がすべて訳されている', () => {
    for (const reason of REASONS) {
      expect(describeViolation(reason, null)).toBe(reason)
    }
    setLocale('ja')
    for (const reason of REASONS) {
      expect(describeViolation(reason, null)).toMatch(/\p{Script=Hiragana}/u)
    }
    expect(describeViolation('not your turn', 'Bob')).toBe('Bob: 手番ではありません')
  })

  it('名前を、言語に合わせて区切る', () => {
    expect(listNames(['Ann', 'Bob'])).toBe('Ann, Bob')
    setLocale('ja')
    expect(listNames(['Ann', 'Bob'])).toBe('Ann、Bob')
  })

  it('自分で投げるエラーだけを訳す', () => {
    setLocale('ja')
    expect(describeError(new CodedError('error.gameFull'))).toBe('満員です。')
    expect(describeError(new Error('raw'))).toBe('raw')
  })
})

describe('ログ', () => {
  it.each(moves)('%j', (payload, english, japanese) => {
    const item = { seat: 0, payload, stale: false } as HistoryItem
    expect(describeHistory(item)).toBe(english)
    expect(describeHistory({ ...item, stale: true })).toBe(`${english} (too late)`)
    setLocale('ja')
    expect(describeHistory(item)).toBe(japanese)
    expect(describeHistory({ ...item, stale: true })).toBe(`${japanese}(間に合わず無効)`)
  })
})
