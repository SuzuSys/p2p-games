import { afterEach, describe, expect, it, vi } from 'vitest'
import { replay } from '@/games/modernArt/session'
import { Peer, sync } from '@/p2p/__tests__/peers'
import { type Entry, sealEntry } from '@/p2p/entry'
import { CHAT_ID, MESSAGE_MAX, readChat } from '../messages'

const peers: Peer[] = []

async function create (count: number): Promise<Peer[]> {
  const created = await Promise.all(Array.from({ length: count }, () => Peer.create()))
  peers.push(...created)
  return created
}

function say (peer: Peer, name: string, message: string): Promise<Entry> {
  return peer.log.append(CHAT_ID, { type: 'message', name, message }, async () => {})
}

function rename (peer: Peer, name: string): Promise<Entry> {
  return peer.log.append(CHAT_ID, { type: 'rename', name }, async () => {})
}

const chatOf = (peer: Peer) => readChat(peer.log.entriesOf(CHAT_ID))
const textsOf = (peer: Peer) => chatOf(peer).messages.map(item => item.message)

afterEach(() => {
  for (const peer of peers.splice(0)) {
    peer.log.close()
  }
})

describe('チャット', () => {
  it('同時に発言しても、全員が同じ並びになる', async () => {
    const [a, b] = await create(2) as [Peer, Peer]
    await say(a, 'Ann', 'hi')
    sync(a, b)
    await vi.waitFor(() => expect(textsOf(b)).toEqual(['hi']))
    await Promise.all([say(a, 'Ann', 'a'), say(b, 'Bob', 'b')])
    sync(a, b)
    await vi.waitFor(() => expect(textsOf(a)).toHaveLength(3))
    await vi.waitFor(() => expect(textsOf(b)).toEqual(textsOf(a)))
    const entries = a.log.entriesOf(CHAT_ID)
    expect(readChat(entries.toReversed())).toEqual(readChat(entries))
  })

  it('なりすましや書き換えは表示しない', async () => {
    const [a, b] = await create(2) as [Peer, Peer]
    const { raw } = await say(a, 'Ann', 'hello')
    const [text, signature] = JSON.parse(raw) as [string, string]
    b.shared.push([
      JSON.stringify([text.replace('hello', 'bye'), signature]),
      JSON.stringify([text.replace(a.identity.publicKey, b.identity.publicKey), signature]),
    ])
    sync(a, b)
    await vi.waitFor(() => expect(a.alerts).toEqual(['invalid']))
    expect(textsOf(a)).toEqual(['hello'])
  })

  it('消された発言は元に戻る', async () => {
    const [a, b] = await create(2) as [Peer, Peer]
    const { raw } = await say(a, 'Ann', 'hello')
    sync(a, b)
    b.shared.delete(0, 1)
    sync(a, b)
    expect(a.alerts).toEqual(['deleted'])
    expect(textsOf(a)).toEqual(['hello'])
    await vi.waitFor(() => expect(a.shared.toArray()).toEqual([raw]))
  })

  it.each([
    null,
    'hello',
    { type: 'message', name: 'Ann' },
    { type: 'message', name: 'Ann', message: '  ' },
    { type: 'message', name: 'Ann', message: 'x'.repeat(MESSAGE_MAX + 1) },
    { type: 'message', name: 'too long name', message: 'hi' },
  ])('署名が正しくても、形式が違えば表示しない (%#)', async payload => {
    const [a] = await create(1) as [Peer]
    const entry = await sealEntry(a.identity, { game: CHAT_ID, prev: null, heads: [], payload })
    expect(readChat([entry])).toMatchObject({ messages: [], malformed: 1 })
  })

  it('前の発言が届いていない発言も、末尾に表示する', async () => {
    const [a] = await create(1) as [Peer]
    const first = await say(a, 'Ann', '1')
    await say(a, 'Ann', '2')
    const third = await say(a, 'Ann', '3')
    const view = readChat([third, first])
    expect(view.messages.map(item => item.message)).toEqual(['1', '3'])
    expect(view.incomplete).toBe(true)
    expect(chatOf(a).incomplete).toBe(false)
  })
})

describe('名前', () => {
  it('名前を変えると、これまでの発言にも反映する', async () => {
    const [a] = await create(1) as [Peer]
    await say(a, 'Ann', 'hi')
    await rename(a, 'Anna')
    expect(chatOf(a).messages).toMatchObject([{ message: 'hi', name: 'Anna', tag: null }])
  })

  it('見分けにくい名前を違う人が使ったら、印を付ける', async () => {
    const [a, b, c] = await create(3) as [Peer, Peer, Peer]
    const entries = [
      await say(a, 'Bob', '1'), await say(b, 'bob\u200B', '2'), await say(c, 'Cat', '3'),
    ]
    const tags = new Map(readChat(entries).messages.map(({ message, tag }) => [message, tag]))
    expect(tags.get('1')).toBe(`#${a.identity.publicKey.slice(0, 4)}`)
    expect(tags.get('2')).toBe(`#${b.identity.publicKey.slice(0, 4)}`)
    expect(tags.get('3')).toBeNull()
  })
})

describe('ゲームのログとの分離', () => {
  it('互いのログへ写しても影響しない', async () => {
    const [a] = await create(1) as [Peer]
    await say(a, 'Ann', 'hi')
    const before = chatOf(a)
    const move = await a.log.append('modernArt/1', { type: 'choose', choice: 'player' }, async () => {})
    expect(chatOf(a)).toEqual(before)
    const view = await replay('modernArt/1', a.log.entriesOf('modernArt/1'))
    expect(view).toMatchObject({ stage: 'lobby', players: [a.identity.publicKey] })
    expect(move.game).toBe('modernArt/1')
  })
})
