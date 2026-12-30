import { afterEach, describe, expect, it, vi } from 'vitest'
import { Peer, sync } from '@/p2p/__tests__/peers'
import { type Entry, sealEntry } from '@/p2p/entry'
import { CARDS } from '../cards'
import { type Action, currentOpenBid, type Seat } from '../engine'
import { commitmentOf, createStart, type GameView, type Payload, replay, roomGame, type Start, waitingSeats } from '../session'

let peers: Peer[] = []

afterEach(() => {
  for (const peer of peers.splice(0)) {
    peer.log.close()
  }
})

/** 席順に並んだ参加者と、開始済みのゲーム。最初の手番は席 0 */
async function setup (count = 3, edit: (start: Start) => void = () => {}) {
  peers = await Promise.all(Array.from({ length: count }, () => Peer.create()))
  const start = createStart(peers.map((peer, i) => ({ key: peer.identity.publicKey, name: `P${i}` })))
  start.players = peers.map((peer, i) => ({ key: peer.identity.publicKey, name: `P${i}` }))
  start.startSeat = 0
  edit(start)
  const first = await peers[0]!.log.append(null, start, async () => {})
  const id = first.hash
  await settle(id, 1)
  await Promise.all(peers.slice(1).map(peer => act(peer, id, { type: 'accept' })))
  await settle(id, count)
  return id
}

async function act (peer: Peer, id: string, payload: Payload): Promise<Entry> {
  return peer.log.append(id, payload, async entries => {
    const view = await replay(id, entries)
    if (!view || view.status === 'broken') {
      throw new Error(view?.violation ?? 'unreadable')
    }
  })
}

/** 全員に count 件の行動が届くまで同期する */
async function settle (id: string, count: number): Promise<void> {
  await vi.waitFor(() => {
    // 再読み込みした人の行動は少し遅れて復元されるので、待つ間も同期を続ける
    sync(...peers)
    for (const peer of peers) {
      expect(peer.log.entriesOf(id)).toHaveLength(count)
    }
  }, { interval: 1 })
}

async function viewOf (peer: Peer, id: string): Promise<GameView> {
  return (await replay(id, peer.log.entriesOf(id)))!
}

const action = (value: Action): Payload => ({ type: 'action', action: value })

/** 指定した競り形式のカードを席 0 の最初の手札にする */
function dealFirst (kind: string) {
  return (start: Start) => {
    const at = start.deck.findIndex(card => CARDS[card]!.kind === kind)
    const card = start.deck[at]!
    start.deck[at] = start.deck[0]!
    start.deck[0] = card
  }
}

describe('開始', () => {
  it('全員が参加するまで始まらない', async () => {
    const id = await setup()
    const entries = peers[0]!.log.entriesOf(id)
    expect((await replay(id, entries))!.status).toBe('active')
    const partial = (await replay(id, entries.slice(0, 2)))!
    expect(partial.status).toBe('inviting')
    expect(waitingSeats(partial)).toHaveLength(1)
  })

  it('山札に過不足があるゲームは読み込まない', async () => {
    const [peer] = peers = [await Peer.create()]
    const start = createStart(['a', 'b', peer!.identity.publicKey].map(key => ({ key, name: key })))
    start.deck[0] = start.deck[1]!
    const entry = await sealEntry(peer!.identity, { game: null, prev: null, heads: [], payload: start })
    expect(await replay(entry.hash, [entry])).toBeNull()
  })
})

describe('参加の取り消し', () => {
  const accept: Payload = { type: 'accept' }
  const leave: Payload = { type: 'leave' }

  it('自分の参加だけが外れ、もう一度参加できる', async () => {
    peers = await Promise.all([0, 1, 2].map(() => Peer.create()))
    const start = createStart(peers.map((peer, i) => ({ key: peer.identity.publicKey, name: `P${i}` })))
    const { hash: id } = await peers[0]!.log.append(null, start, async () => {})
    const seats = peers.map(peer => start.players.findIndex(player => player.key === peer.identity.publicKey))
    await settle(id, 1)
    await act(peers[1]!, id, accept)
    await settle(id, 2)
    await act(peers[0]!, id, leave)
    await settle(id, 3)
    const view = await viewOf(peers[2]!, id)
    expect(view).toMatchObject({ status: 'inviting', violation: null })
    expect(seats.map(seat => view.accepted[seat])).toEqual([false, true, false])

    await act(peers[2]!, id, accept)
    await act(peers[0]!, id, accept)
    await settle(id, 5)
    expect((await viewOf(peers[1]!, id)).status).toBe('active')
  })

  it('最後の人の参加や最初の行動と行き違っても、違反にならず続けられる', async () => {
    const statuses = new Set<string>()
    for (let i = 0; i < 60 && statuses.size < 2; i++) {
      const people = await Promise.all([0, 1, 2].map(() => Peer.create()))
      const [a, b, c] = people.map(peer => peer.identity)
      for (const peer of people) {
        peer.log.close()
      }
      const start = createStart([a!, b!, c!].map((identity, seat) => ({ key: identity.publicKey, name: `P${seat}` })))
      start.players = [a!, b!, c!].map((identity, seat) => ({ key: identity.publicKey, name: `P${seat}` }))
      start.startSeat = 0
      const first = await sealEntry(a!, { game: null, prev: null, heads: [], payload: start })
      const id = first.hash
      const joinB = await sealEntry(b!, { game: id, prev: null, heads: [id], payload: accept })
      // b の取り消しと c の参加が行き違い、a は取り消しを知らずに始める
      const leaveB = await sealEntry(b!, { game: id, prev: joinB.hash, heads: [], payload: leave })
      const joinC = await sealEntry(c!, { game: id, prev: null, heads: [joinB.hash], payload: accept })
      const play = await sealEntry(a!, { game: id, prev: id, heads: [joinC.hash], payload: action({ type: 'play', slot: 0, card: start.deck[0]! }) })
      // c はそのカードに反応し、b は c の参加だけを知って参加し直す
      const replyC = await sealEntry(c!, { game: id, prev: joinC.hash, heads: [play.hash], payload: action({ type: 'pass' }) })
      const again = await sealEntry(b!, { game: id, prev: leaveB.hash, heads: [joinC.hash], payload: accept })

      const before = (await replay(id, [first, joinB, leaveB, joinC, play]))!
      expect(before.violation).toBeNull()
      statuses.add(before.status)
      if (before.status === 'inviting') {
        expect(before.accepted).toEqual([true, false, true])
        const after = (await replay(id, [first, joinB, leaveB, joinC, play, replyC, again]))!
        expect(after).toMatchObject({ status: 'active', violation: null })
        expect(after.state.phase.type).toBe('play')
      } else {
        const after = (await replay(id, [first, joinB, leaveB, joinC, play, again]))!
        expect(after).toMatchObject({ status: 'active', violation: null })
        expect(after.accepted).toEqual([true, true, true])
      }
    }
    expect(statuses).toEqual(new Set(['inviting', 'active']))
  })
})

describe('違反', () => {
  it('手札と違うカードを出すとゲームが止まる', async () => {
    const id = await setup()
    const view = await viewOf(peers[0]!, id)
    await expect(act(peers[0]!, id, action({ type: 'play', slot: 0, card: view.deck[1]! }))).rejects.toThrow('card does not match the deck')

    // 検査を外したクライアントが書き込んだ場合
    await peers[0]!.log.append(id, action({ type: 'play', slot: 0, card: view.deck[1]! }), async () => {})
    await settle(id, 4)
    const result = await viewOf(peers[1]!, id)
    expect(result.status).toBe('broken')
    expect(result.violation).toBe('P0: card does not match the deck')
  })

  it('人によって違う行動を見せると、分岐として検知する', async () => {
    const id = await setup()
    const { deck } = await viewOf(peers[0]!, id)
    const entries = peers[0]!.log.entriesOf(id)
    const links = { game: id, prev: id, heads: entries.slice(1).map(entry => entry.hash) }
    const forks = await Promise.all([0, 1].map(slot => sealEntry(peers[0]!.identity, {
      ...links, payload: action({ type: 'play', slot, card: deck[slot]! }),
    })))
    const view = await replay(id, [...entries, ...forks])
    expect(view!.violation).toBe('P0: conflicting actions by the same player')
  })

  it('参加者でない人の行動は反映しない', async () => {
    const id = await setup()
    const outsider = await Peer.create()
    const entries = peers[0]!.log.entriesOf(id)
    const entry = await sealEntry(outsider.identity, { game: id, prev: null, heads: [], payload: action({ type: 'pass' }) })
    outsider.log.close()
    const view = await replay(id, [...entries, entry])
    expect(view!.status).toBe('active')
    expect(view!.outsiders).toEqual([entry.hash])
  })
})

describe('中止', () => {
  const cancel: Payload = { type: 'cancel' }

  it('招待中でも対戦中でも、参加者なら中止できる', async () => {
    const id = await setup()
    const entries = peers[0]!.log.entriesOf(id)
    const early = await sealEntry(peers[1]!.identity, { game: id, prev: null, heads: [id], payload: cancel })
    expect(await replay(id, [entries[0]!, early])).toMatchObject({ status: 'canceled', canceledBy: 1 })

    await act(peers[2]!, id, cancel)
    await settle(id, 4)
    const view = await viewOf(peers[0]!, id)
    expect(view).toMatchObject({ status: 'canceled', canceledBy: 2, violation: null })
    expect(waitingSeats(view)).toEqual([])
  })

  it('中止と同時の行動は違反にならず、全員が同じ結果になる', async () => {
    // 並び順はハッシュで決まるので、両方の順序が現れるように繰り返す
    const played = new Set<boolean>()
    for (let i = 0; i < 40 && played.size < 2; i++) {
      const id = await setup()
      const { deck } = await viewOf(peers[0]!, id)
      await Promise.all([
        act(peers[0]!, id, action({ type: 'play', slot: 0, card: deck[0]! })),
        act(peers[1]!, id, cancel),
        act(peers[2]!, id, cancel),
      ])
      await settle(id, 6)
      const views = await Promise.all(peers.map(peer => viewOf(peer, id)))
      expect(views[0]).toMatchObject({ status: 'canceled', violation: null })
      expect(views[1]).toEqual(views[0])
      expect(views[2]).toEqual(views[0])
      played.add(views[0]!.history.some(item => item.payload.type === 'action'))
      for (const peer of peers) {
        peer.log.close()
      }
    }
    expect(played.size).toBe(2)
  })

  it('参加者でない人は中止できない', async () => {
    const id = await setup()
    const outsider = await Peer.create()
    outsider.log.close()
    const entry = await sealEntry(outsider.identity, { game: id, prev: null, heads: [], payload: cancel })
    const view = await replay(id, [...peers[0]!.log.entriesOf(id), entry])
    expect(view).toMatchObject({ status: 'active', canceledBy: null, outsiders: [entry.hash] })
  })
})

describe('ルームで進行中のゲーム', () => {
  const view = (id: string, status: GameView['status'], accepted = [true]) => ({ id, status, accepted }) as GameView

  it('対戦中を優先し、同じ状態なら ID の小さい方を、渡す順によらず選ぶ', () => {
    const invites = [view('b', 'inviting'), view('a', 'inviting')]
    const all = [...invites, view('d', 'active'), view('c', 'active')]
    expect(roomGame(invites)!.id).toBe('a')
    expect(roomGame(all)!.id).toBe('c')
    expect(roomGame(all.toReversed())!.id).toBe('c')
  })

  it('誰も参加していない招待は、参加者のいる招待より後にする', () => {
    expect(roomGame([view('a', 'inviting', [false]), view('b', 'inviting')])!.id).toBe('b')
    expect(roomGame([view('a', 'inviting', [false])])!.id).toBe('a')
  })

  it('終わったゲームは、次の開始を妨げない', () => {
    expect(roomGame([view('a', 'finished'), view('b', 'canceled'), view('c', 'broken')])).toBeUndefined()
  })
})

describe('入札', () => {
  async function commitAll (id: string, amounts: number[]) {
    const view = await viewOf(peers[0]!, id)
    await act(peers[0]!, id, action({ type: 'play', slot: 0, card: view.deck[0]! }))
    await settle(id, 4)
    const now = await viewOf(peers[0]!, id)
    await Promise.all(amounts.map(async (amount, seat) =>
      act(peers[seat]!, id, { type: 'commit', hash: await commitmentOf(now, seat, amount, `n${seat}`) })))
  }

  it('全員が出してから公開し、最高額が落札する', async () => {
    const id = await setup(3, dealFirst('sealed'))
    await commitAll(id, [5, 30, 20])
    await settle(id, 7)
    await Promise.all([5, 30, 20].map((amount, seat) =>
      act(peers[seat]!, id, { type: 'reveal', amount, nonce: `n${seat}` })))
    await settle(id, 10)
    const views = await Promise.all(peers.map(peer => viewOf(peer, id)))
    expect(views[0]!.state.money).toEqual([130, 70, 100])
    expect(views[0]!.commits).toEqual([null, null, null])
    expect(views[1]).toEqual(views[0])
    expect(views[2]).toEqual(views[0])
  })

  it('全員が出す前の公開と、出した額と違う公開は違反', async () => {
    const id = await setup(3, dealFirst('sealed'))
    await commitAll(id, [5, 30, 20])
    await expect(act(peers[1]!, id, { type: 'reveal', amount: 30, nonce: 'n1' })).rejects.toThrow('too early')
    await settle(id, 7)
    await expect(act(peers[1]!, id, { type: 'reveal', amount: 31, nonce: 'n1' })).rejects.toThrow('does not match')
  })
})

describe('通しプレイ', () => {
  /** 待たれている人の行動を1つ決める */
  async function choose (view: GameView, seat: Seat, rand: () => number): Promise<Payload> {
    const { phase, money, hands } = view.state
    const raise = (over: number) => over + 1 + Math.floor(rand() * 9)
    switch (phase.type) {
      case 'play': {
        const slot = hands[seat]![Math.floor(rand() * hands[seat]!.length)]!
        return action({ type: 'play', slot, card: view.deck[slot]! })
      }
      case 'addSecond': {
        const slot = hands[seat]!.find(s => {
          const card = CARDS[view.deck[s]!]!
          return card.artist === CARDS[phase.card]!.artist && card.kind !== 'double'
        })
        return action(slot === undefined ? { type: 'declineSecond' } : { type: 'addSecond', slot, card: view.deck[slot]! })
      }
      case 'open': {
        const target = currentOpenBid(view.state)!
        const amount = raise(target.amount)
        return action(rand() < 0.4 && amount <= money[seat]! ? { type: 'openBid', amount, target } : { type: 'openPass', target })
      }
      case 'onceAround': {
        const amount = raise(phase.high.amount)
        return action(rand() < 0.5 && amount <= money[seat]! ? { type: 'bid', amount } : { type: 'pass' })
      }
      case 'fixedPrice': {
        if (phase.price === null) {
          return action({ type: 'setPrice', price: Math.min(20, money[seat]!) })
        }
        return action(rand() < 0.5 && phase.price <= money[seat]! ? { type: 'buy' } : { type: 'pass' })
      }
      case 'sealed': {
        const amount = seat * 5 % (money[seat]! + 1)
        return view.commits.includes(null)
          ? { type: 'commit', hash: await commitmentOf(view, seat, amount, 'n') }
          : { type: 'reveal', amount, nonce: 'n' }
      }
      default: {
        throw new Error('finished')
      }
    }
  }

  it('同時に行動しながら途中で再読み込みしても、全員が同じ結果で終わる', { timeout: 60_000 }, async () => {
    let seed = 7
    const rand = () => {
      seed = (seed * 48_271) % 2_147_483_647
      return seed / 2_147_483_647
    }
    const id = await setup(3)
    let count = 3
    for (let turn = 1; ; turn++) {
      const view = await viewOf(peers[0]!, id)
      if (view.status === 'finished') {
        break
      }
      expect(view.violation).toBeNull()
      // 待たれている全員が、互いの行動を見ずに同時に行動する
      const seats = waitingSeats(view)
      expect(seats.length).toBeGreaterThan(0)
      const payloads: [Seat, Payload][] = []
      for (const seat of seats) {
        payloads.push([seat, await choose(view, seat, rand)])
      }
      await Promise.all(payloads.map(([seat, payload]) => act(peers[seat]!, id, payload)))
      count += seats.length
      if (turn % 40 === 0) {
        const seat = turn / 40 % peers.length
        peers[seat] = peers[seat]!.reload()
      }
      await settle(id, count)
    }
    const views = await Promise.all(peers.map(peer => viewOf(peer, id)))
    expect(views[0]!.state.values).toHaveLength(4)
    expect(views[1]).toEqual(views[0])
    expect(views[2]).toEqual(views[0])
    expect(peers.flatMap(peer => peer.alerts)).toEqual([])

    // 最後の行動と行き違いになった中止は無効
    await act(peers[1]!, id, { type: 'cancel' })
    const after = await viewOf(peers[1]!, id)
    expect(after).toMatchObject({ status: 'finished', canceledBy: null, violation: null })
    expect(after.history.at(-1)!.stale).toBe(true)
  })
})
