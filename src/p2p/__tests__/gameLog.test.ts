import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Entry, openEntry, sealEntry, sortEntries } from '../entry'
import { Peer, sync } from './peers'

async function accept () {}
const peers: Peer[] = []

async function create (count: number): Promise<Peer[]> {
  const created = await Promise.all(Array.from({ length: count }, () => Peer.create()))
  peers.push(...created)
  return created
}

function hashes (entries: Entry[]): string[] {
  return sortEntries(entries).ordered.map(entry => entry.hash)
}

afterEach(() => {
  for (const peer of peers.splice(0)) {
    peer.log.close()
  }
})

describe('署名', () => {
  it('本文を書き換えた行動や、他人を名乗る行動は読み込めない', async () => {
    const [a, b] = await create(2) as [Peer, Peer]
    const entry = await sealEntry(a.identity, { game: null, prev: null, heads: [], payload: { amount: 10 } })
    expect(await openEntry(entry.raw)).toEqual(entry)

    const [text, signature] = JSON.parse(entry.raw) as [string, string]
    expect(await openEntry(JSON.stringify([text.replace('10', '99'), signature]))).toBeNull()
    expect(await openEntry(JSON.stringify([text.replace(a.identity.publicKey, b.identity.publicKey), signature]))).toBeNull()
  })

  it.each([null, 1, '', '[]', '{"a":1}', '["{}","x"]'])('不正な形式 %j は読み込めない', async raw => {
    expect(await openEntry(raw)).toBeNull()
  })
})

describe('並び順', () => {
  it('届いた順によらず、見えていた行動が先に来る同じ並びになる', async () => {
    const [a, b] = await create(2) as [Peer, Peer]
    const start = await a.log.append(null, 'start', accept)
    sync(a, b)
    await vi.waitFor(() => expect(b.log.entriesOf(start.hash)).toHaveLength(1))
    // 同時に行動する
    await Promise.all([a.log.append(start.hash, 'a1', accept), b.log.append(start.hash, 'b1', accept)])
    sync(a, b)
    await vi.waitFor(() => expect(a.log.entriesOf(start.hash)).toHaveLength(3))
    await vi.waitFor(() => expect(b.log.entriesOf(start.hash)).toHaveLength(3))
    const last = await a.log.append(start.hash, 'a2', accept)
    expect(last.heads).toHaveLength(1)

    const entries = a.log.entriesOf(start.hash)
    const expected = hashes(entries)
    expect(expected[0]).toBe(start.hash)
    expect(expected[3]).toBe(last.hash)
    expect(hashes(entries.toReversed())).toEqual(expected)
  })

  it('見えていたはずの行動が届くまでは保留する', async () => {
    const [a] = await create(1) as [Peer]
    const start = await a.log.append(null, 'start', accept)
    await a.log.append(start.hash, 1, accept)
    const last = await a.log.append(start.hash, 2, accept)
    const entries = a.log.entriesOf(start.hash)
    const { ordered, pending } = sortEntries([entries[0]!, entries[2]!])
    expect(ordered).toHaveLength(1)
    expect(pending).toEqual([last])
  })
})

describe('共有ログ', () => {
  it('検証で却下した行動は共有も保存もしない', async () => {
    const [a] = await create(1) as [Peer]
    await expect(a.log.append(null, 'x', () => Promise.reject(new Error('no')))).rejects.toThrow('no')
    expect(a.shared.length).toBe(0)
    expect(a.saved).toEqual([])
    // 却下の後も続けて使える
    await a.log.append(null, 'y', accept)
    expect(a.shared.length).toBe(1)
  })

  it('削除を検知し、手元の記録から復元する', async () => {
    const [a, b] = await create(2) as [Peer, Peer]
    const start = await a.log.append(null, 'start', accept)
    sync(a, b)
    await vi.waitFor(() => expect(b.log.entriesOf(start.hash)).toHaveLength(1))

    b.shared.delete(0, 1)
    sync(a, b)
    expect(a.alerts).toEqual(['deleted'])
    expect(a.log.entriesOf(start.hash)).toHaveLength(1)
    await vi.waitFor(() => expect(a.shared.toArray()).toEqual([start.raw]))
  })

  it('不正なデータの追加を検知し、反映しない', async () => {
    const [a, b] = await create(2) as [Peer, Peer]
    b.shared.push(['garbage', { x: 1 }])
    sync(a, b)
    await vi.waitFor(() => expect(a.alerts).toEqual(['invalid']))
    expect(a.log.gameIds()).toEqual([])
  })

  it('全員が再読み込みしても、保存した記録から復元して続けられる', async () => {
    let [a, b] = await create(2) as [Peer, Peer]
    const start = await a.log.append(null, 'start', accept)
    sync(a, b)
    await vi.waitFor(() => expect(b.saved).toHaveLength(1))
    const second = await b.log.append(start.hash, 'b1', accept)

    // b の行動が a に届く前に、2人とも再読み込みする
    a = a.reload()
    b = b.reload()
    peers.push(a, b)
    await vi.waitFor(() => expect(b.shared.length).toBe(2))
    sync(a, b)
    await vi.waitFor(() => expect(a.log.entriesOf(start.hash)).toHaveLength(2))
    const third = await b.log.append(start.hash, 'b2', accept)
    expect(third.prev).toBe(second.hash)
    expect([...a.alerts, ...b.alerts]).toEqual([])
  })
})
