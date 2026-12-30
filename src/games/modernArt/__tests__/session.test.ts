import { afterEach, describe, expect, it, vi } from 'vitest'
import { Peer, sync } from '@/p2p/__tests__/peers'
import { type Entry, sealEntry } from '@/p2p/entry'
import { CARDS } from '../cards'
import { type Action, currentOpenBid, type Seat } from '../engine'
import {
  type Choice, commitmentOf, createStart, gameId, type GameView, isOver, type LobbyView, type Payload, replay, roomGame,
  type RoomView, type Start, waitingSeats,
} from '../session'

let peers: Peer[] = []

afterEach(() => {
  for (const peer of peers.splice(0)) {
    peer.log.close()
  }
})

const ID = gameId(1)

const choose = (choice: Choice, absent?: string[]): Payload => ({ type: 'choose', choice, absent })

/** 指定した人を、その席順で Player にする。最初の手番は席 0 */
function startOf (people: Peer[]): Start {
  const players = people.map((peer, i) => ({ key: peer.identity.publicKey, name: `P${i}` }))
  return { ...createStart(players), players, startSeat: 0 }
}

/** 席順に並んだ参加者と、開始済みのゲーム */
async function setup (count = 3, edit: (start: Start) => void = () => {}) {
  peers = await Promise.all(Array.from({ length: count }, () => Peer.create()))
  await Promise.all(peers.map(peer => act(peer, ID, choose('player'))))
  await settle(ID, count)
  const start = startOf(peers)
  edit(start)
  await act(peers[0]!, ID, start)
  await settle(ID, count + 1)
  return ID
}

async function act (peer: Peer, id: string, payload: Payload): Promise<Entry> {
  return peer.log.append(id, payload, async entries => {
    const view = await replay(id, entries)
    if (view.status === 'broken') {
      throw new Error(view.violation!)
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
  return await replay(id, peer.log.entriesOf(id)) as GameView
}

async function lobbyOf (peer: Peer): Promise<LobbyView> {
  return await replay(ID, peer.log.entriesOf(ID)) as LobbyView
}

const action = (value: Exclude<Action, { type: 'sealedBid' }>): Payload => ({ type: 'action', action: value })

/** 指定した競り形式のカードを席 0 の最初の手札にする */
function dealFirst (kind: string) {
  return (start: Start) => {
    const at = start.deck.findIndex(card => CARDS[card]!.kind === kind)
    const card = start.deck[at]!
    start.deck[at] = start.deck[0]!
    start.deck[0] = card
  }
}

describe('ロビー', () => {
  it('Player と Spectator を選び、未選択に戻して選び直せる', async () => {
    peers = await Promise.all([0, 1, 2].map(() => Peer.create()))
    const [a, b, c] = peers.map(peer => peer.identity.publicKey)
    await act(peers[0]!, ID, choose('player'))
    await act(peers[1]!, ID, choose('spectator'))
    await act(peers[2]!, ID, choose('player'))
    await settle(ID, 3)
    const lobby = await lobbyOf(peers[1]!)
    expect(lobby.players.toSorted()).toEqual([a!, c!].toSorted())
    expect(lobby.spectators).toEqual([b])

    await act(peers[0]!, ID, choose('none'))
    await act(peers[1]!, ID, choose('player'))
    await settle(ID, 5)
    const next = await lobbyOf(peers[2]!)
    expect(next.players.toSorted()).toEqual([b!, c!].toSorted())
    expect(next.spectators).toEqual([])
  })

  it('6人が同時に Player を選ぶと、全員の画面で同じ5人だけが認められる', async () => {
    peers = await Promise.all(Array.from({ length: 6 }, () => Peer.create()))
    await Promise.all(peers.map(peer => act(peer, ID, choose('player'))))
    await settle(ID, 6)
    const views = await Promise.all(peers.map(peer => lobbyOf(peer)))
    expect(views[0]!.players).toHaveLength(5)
    expect(views[0]!.rejected).toHaveLength(1)
    for (const view of views) {
      expect(view).toEqual(views[0])
    }

    const out = peers.find(peer => peer.identity.publicKey === views[0]!.rejected[0])!
    await act(out, ID, choose('spectator'))
    expect(await lobbyOf(out)).toMatchObject({ rejected: [], spectators: [out.identity.publicKey] })
  })

  it('満員のときだけ、切断中の人と入れ替われる', async () => {
    peers = await Promise.all(Array.from({ length: 6 }, () => Peer.create()))
    const keys = peers.map(peer => peer.identity.publicKey)
    await Promise.all(peers.slice(0, 4).map(peer => act(peer, ID, choose('player'))))
    await settle(ID, 4)
    await act(peers[4]!, ID, choose('player', [keys[0]!]))
    await settle(ID, 5)
    expect((await lobbyOf(peers[0]!)).players).toContain(keys[0])
    await act(peers[5]!, ID, choose('player', [keys[0]!]))
    expect((await lobbyOf(peers[5]!)).players.toSorted()).toEqual(keys.slice(1).toSorted())
  })
})

describe('開始', () => {
  /** peers の全員が choices のとおりに選んだロビー */
  async function lobby (...choices: Choice[]) {
    peers = await Promise.all(choices.map(() => Peer.create()))
    await Promise.all(peers.map((peer, i) => act(peer, ID, choose(choices[i]!))))
    await settle(ID, choices.length)
  }

  it('Player を選んだ人だけで始まる', async () => {
    await lobby('player', 'player', 'player', 'spectator')
    await act(peers[0]!, ID, startOf(peers.slice(0, 3)))
    await settle(ID, 5)
    const view = await viewOf(peers[3]!, ID)
    expect(view).toMatchObject({ stage: 'game', status: 'active', outsiders: [] })
    expect(view.players).toHaveLength(3)
  })

  it('不正な開始は違反', async () => {
    await lobby('player', 'player', 'player', 'spectator')
    const [a, b, c, d] = peers as [Peer, Peer, Peer, Peer]
    await expect(act(d, ID, startOf([a, b, c]))).rejects.toThrow('not a player')
    await expect(act(a, ID, startOf([a, b, d]))).rejects.toThrow('did not choose to play')
    await expect(act(a, ID, startOf([a, b]))).rejects.toThrow('unknown action')
    const start = startOf([a, b, c])
    start.deck[0] = start.deck[1]!
    await expect(act(a, ID, start)).rejects.toThrow('unknown action')
    await expect(act(a, ID, action({ type: 'pass' }))).rejects.toThrow('has not started')
  })

  it('開始と行き違いで選択を変えても、始まったゲームは変わらない', async () => {
    // 並び順はハッシュで決まるので、いろいろな順序で確かめる
    for (let i = 0; i < 10; i++) {
      await lobby('player', 'player', 'player', 'spectator')
      const [a, b, c, d] = peers as [Peer, Peer, Peer, Peer]
      await Promise.all([
        act(a, ID, startOf([a, b, c])),
        act(b, ID, choose('none')),
        act(d, ID, choose('player')),
      ])
      await settle(ID, 7)
      const views = await Promise.all(peers.map(peer => viewOf(peer, ID)))
      expect(views[0]).toMatchObject({ status: 'active', violation: null, outsiders: [] })
      expect(views[0]!.players.map(player => player.key)).toEqual([a, b, c].map(peer => peer.identity.publicKey))
      for (const view of views) {
        expect(view).toEqual(views[0])
      }
      // 取り消そうとした人も、そのまま行動できる
      await act(a, ID, action({ type: 'play', slot: 0, card: views[0]!.deck[0]! }))
      await act(b, ID, { type: 'cancel' })
      for (const peer of peers) {
        peer.log.close()
      }
    }
  })

  it('同時に開始しても1つに決まり、選ばれなかった方への行動は無効になる', async () => {
    const stale = new Set<boolean>()
    for (let i = 0; i < 40 && stale.size < 2; i++) {
      await lobby('player', 'player', 'player')
      const [a, b] = peers as [Peer, Peer]
      const mine = startOf(peers)
      await Promise.all([act(a, ID, mine), act(b, ID, startOf(peers))])
      // b の開始を知る前に、a が自分の開始に続けて行動する
      await act(a, ID, action({ type: 'play', slot: 0, card: mine.deck[0]! }))
      await settle(ID, 6)
      const views = await Promise.all(peers.map(peer => viewOf(peer, ID)))
      expect(views[0]).toMatchObject({ status: 'active', violation: null })
      expect(views[1]).toEqual(views[0])
      expect(views[2]).toEqual(views[0])
      stale.add(views[0]!.history[0]!.stale)
      // どちらに決まっても、続けて行動できる
      if (views[0]!.history[0]!.stale) {
        await act(a, ID, action({ type: 'play', slot: 0, card: views[0]!.deck[0]! }))
      }
      for (const peer of peers) {
        peer.log.close()
      }
    }
    expect(stale.size).toBe(2)
  })
})

describe('違反', () => {
  it('手札と違うカードを出すとゲームが止まる', async () => {
    const id = await setup()
    const view = await viewOf(peers[0]!, id)
    await expect(act(peers[0]!, id, action({ type: 'play', slot: 0, card: view.deck[1]! }))).rejects.toThrow('card does not match the deck')

    // 検査を外したクライアントが書き込んだ場合
    await peers[0]!.log.append(id, action({ type: 'play', slot: 0, card: view.deck[1]! }), async () => {})
    await settle(id, 5)
    const result = await viewOf(peers[1]!, id)
    expect(result.status).toBe('broken')
    expect(result.violation).toBe('P0: card does not match the deck')
  })

  it('人によって違う行動を見せると、分岐として検知する', async () => {
    const id = await setup()
    const before = await viewOf(peers[0]!, id)
    const { deck } = before
    const entries = peers[0]!.log.entriesOf(id)
    const links = { game: id, prev: before.start, heads: [] }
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
    const entry = await sealEntry(outsider.identity, { game: id, prev: null, heads: [(await viewOf(peers[0]!, id)).start], payload: action({ type: 'pass' }) })
    outsider.log.close()
    const view = await replay(id, [...entries, entry])
    expect(view).toMatchObject({ status: 'active', outsiders: [entry.hash] })
  })
})

describe('中止', () => {
  const cancel: Payload = { type: 'cancel' }

  it('Player なら誰でも中止できる', async () => {
    const id = await setup()
    await act(peers[2]!, id, cancel)
    await settle(id, 5)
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
      await settle(id, 7)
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
    const entry = await sealEntry(outsider.identity, { game: id, prev: null, heads: [(await viewOf(peers[0]!, id)).start], payload: cancel })
    const view = await replay(id, [...peers[0]!.log.entriesOf(id), entry])
    expect(view).toMatchObject({ status: 'active', canceledBy: null, outsiders: [entry.hash] })
  })
})

describe('ルームで進行中のゲーム', () => {
  const view = (number: number, status: RoomView['status']) => [gameId(number), { id: gameId(number), status } as RoomView] as const

  it('番号順で最初の、終わっていないゲームを選ぶ', () => {
    expect(roomGame(new Map())).toMatchObject({ id: gameId(1), stage: 'lobby', players: [] })
    expect(roomGame(new Map([view(2, 'waiting'), view(1, 'active')])).id).toBe(gameId(1))
    const over = [view(1, 'finished'), view(2, 'canceled'), view(3, 'broken')]
    expect(over.every(([, item]) => isOver(item))).toBe(true)
    expect(roomGame(new Map(over)).id).toBe(gameId(4))
    expect(roomGame(new Map([...over, view(4, 'active'), view(5, 'waiting')])).id).toBe(gameId(4))
  })
})

describe('入札', () => {
  async function commitAll (id: string, amounts: number[]) {
    const view = await viewOf(peers[0]!, id)
    await act(peers[0]!, id, action({ type: 'play', slot: 0, card: view.deck[0]! }))
    await settle(id, 5)
    const now = await viewOf(peers[0]!, id)
    await Promise.all(amounts.map(async (amount, seat) =>
      act(peers[seat]!, id, { type: 'commit', hash: await commitmentOf(now, seat, amount, `n${seat}`) })))
  }

  it('全員が出してから公開し、最高額が落札する', async () => {
    const id = await setup(3, dealFirst('sealed'))
    await commitAll(id, [5, 30, 20])
    await settle(id, 8)
    await Promise.all([5, 30, 20].map((amount, seat) =>
      act(peers[seat]!, id, { type: 'reveal', amount, nonce: `n${seat}` })))
    await settle(id, 11)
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
    await settle(id, 8)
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
    let count = 4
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
