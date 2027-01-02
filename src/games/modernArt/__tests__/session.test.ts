import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Peer, sync } from '@/p2p/__tests__/peers'
import { encodeValues } from '@/p2p/commutative'
import { type Entry, sealEntry } from '@/p2p/entry'
import { sealBox } from '@/p2p/sealedBox'
import { CARDS, DEALS } from '../cards'
import { findBadStep, parseDeck } from '../deck'
import { createGame, currentOpenBid, type Seat } from '../engine'
import {
  type Choice, commitmentOf, createSecret, createStart, dealtRounds, dealtSlots, type GameAction, gameId, type GameSecret,
  type GameView, isOver, type LobbyView, openDeal, type OpenedCard, type Payload, pendingSetup, prepareSetup, replay,
  roomGame, type RoomView, type Start, waitingSeats,
} from '../session'

let peers: Peer[] = []

afterEach(() => {
  for (const peer of peers.splice(0)) {
    peer.log.close()
  }
})

const ID = gameId(1)

const choose = (choice: Choice, absent?: string[]): Payload => ({ type: 'choose', choice, absent })

function startOf (people: Peer[]): Start {
  return createStart(people.map((peer, i) => ({ key: peer.identity.publicKey, name: `P${i}` })))
}

/** 準備にかかる計算が重いので、1度だけ行った結果を使い回す。人は抽選後の席順 */
interface Base {
  people: Peer[]
  secrets: GameSecret[]
  /** 行動した順の記録 */
  raws: string[]
  /** 席ごとの、最初の手札 */
  hands: Map<number, OpenedCard>[]
}
let base: Base

/** raws のうち、各段階が終わるまでの件数(3人の場合) */
const DONE = { start: 4, envelope: 7, open: 10, shuffle: 13, rekey: 16, deal: 19 }

async function prepareBase (): Promise<Base> {
  peers = await Promise.all([0, 1, 2].map(() => Peer.create()))
  const secrets = await Promise.all(peers.map(() => createSecret()))
  let count = 0
  const perform = async (peer: Peer, payload: Payload) => {
    await act(peer, ID, payload)
    await settle(ID, ++count)
  }
  for (const peer of peers) {
    await perform(peer, choose('player'))
  }
  await perform(peers[0]!, startOf(peers))
  for (;;) {
    const view = await viewOf(peers[0]!, ID)
    const [seat] = waitingSeats(view)
    if (view.status === 'active') {
      const at = view.players.map(player => peers.findIndex(peer => peer.identity.publicKey === player.key))
      const sorted = { people: at.map(i => peers[i]!), secrets: at.map(i => secrets[i]!) }
      const hands = await Promise.all(sorted.secrets.map((secret, to) => openDeal(view, to, 1, secret)))
      return { ...sorted, raws: peers[0]!.saved, hands: hands as Map<number, OpenedCard>[] }
    }
    const i = peers.findIndex(peer => peer.identity.publicKey === view.players[seat!]!.key)
    await perform(peers[i]!, await prepareSetup(view, seat!, secrets[i]!))
  }
}

beforeAll(async () => {
  do {
    base = await prepareBase()
    for (const peer of peers.splice(0)) {
      peer.log.close()
    }
    // 入札のテストに使うカードが、最初の手番の人に配られるまで繰り返す
  } while (![...base.hands[0]!.values()].some(({ card }) => CARDS[card]!.kind === 'sealed'))
}, 120_000)

/** 指定した件数まで進んだゲーム。peers は抽選後の席順に並ぶ */
async function setup (count = DONE.deal) {
  peers = base.people.map(peer => Peer.restore(peer.identity, base.raws.slice(0, count)))
  await settle(ID, count)
  return ID
}

/** 席 0 の最初の手札から、条件に合うカードを出す行動 */
function playFirst (match: (card: number) => boolean = () => true): Payload {
  const [slot, { card, keys }] = [...base.hands[0]!].find(([, opened]) => match(opened.card))!
  return action({ type: 'play', slot, card, keys })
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

/** 準備がすべて終わった状態 */
async function fullView (): Promise<GameView> {
  const peer = Peer.restore(base.people[0]!.identity, base.raws)
  await vi.waitFor(() => expect(peer.log.entriesOf(ID)).toHaveLength(base.raws.length))
  peer.log.close()
  return viewOf(peer, ID)
}

async function lobbyOf (peer: Peer): Promise<LobbyView> {
  return await replay(ID, peer.log.entriesOf(ID)) as LobbyView
}

const action = (value: GameAction): Payload => ({ type: 'action', action: value })

describe('配る位置', () => {
  it.each([3, 4, 5])('%i人: ルールの計算と一致し、重ならない', players => {
    const seats = Array.from({ length: players }, (_, seat) => seat)
    expect(seats.map(seat => dealtSlots(players, 1, seat))).toEqual(createGame(players).hands)
    const all = [1, 2, 3, 4].flatMap(round => seats.flatMap(seat => dealtSlots(players, round, seat)))
    const total = DEALS[players]!.reduce((sum, count) => sum + count, 0) * players
    expect(all).toEqual(Array.from({ length: total }, (_, i) => i))
  })
})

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
    expect(view).toMatchObject({ stage: 'game', status: 'preparing', outsiders: [] })
    expect(view.players).toHaveLength(3)
  })

  it('不正な開始は違反', async () => {
    await lobby('player', 'player', 'player', 'spectator')
    const [a, b, c, d] = peers as [Peer, Peer, Peer, Peer]
    await expect(act(d, ID, startOf([a, b, c]))).rejects.toThrow('not a player')
    await expect(act(a, ID, startOf([a, b, d]))).rejects.toThrow('did not choose to play')
    await expect(act(a, ID, startOf([a, b]))).rejects.toThrow('unknown action')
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
      expect(views[0]).toMatchObject({ status: 'preparing', violation: null, outsiders: [] })
      expect(views[0]!.players.map(player => player.key)).toEqual([a, b, c].map(peer => peer.identity.publicKey))
      for (const view of views) {
        expect(view).toEqual(views[0])
      }
      // 取り消そうとした人も、そのまま行動できる
      await act(b, ID, await prepareSetup(views[1]!, 1, await createSecret()))
      for (const peer of peers) {
        peer.log.close()
      }
    }
  })

  it('同時に開始しても1つに決まり、選ばれなかった方への行動は無効になる', async () => {
    const winners = new Set<number>()
    for (let i = 0; i < 40 && winners.size < 2; i++) {
      await lobby('player', 'player', 'player')
      const [a, b] = peers as [Peer, Peer]
      const [mine] = await Promise.all([act(a, ID, startOf(peers)), act(b, ID, startOf(peers))])
      // b の開始を知る前に、a が自分の開始に続けて行動する
      const secret = await createSecret()
      await act(a, ID, await prepareSetup(await viewOf(a, ID), 0, secret))
      await settle(ID, 6)
      const views = await Promise.all(peers.map(peer => viewOf(peer, ID)))
      expect(views[0]).toMatchObject({ status: 'preparing', violation: null })
      expect(views[1]).toEqual(views[0])
      expect(views[2]).toEqual(views[0])
      const won = views[0]!.start === mine.hash
      winners.add(won ? 0 : 1)
      expect(views[0]!.setup.envelopes[0] === null).toBe(!won)
      // 選ばれなかった場合は、選ばれた開始に対してやり直せる
      if (!won) {
        await act(a, ID, await prepareSetup(views[0]!, 0, secret))
        expect((await viewOf(a, ID)).setup.envelopes[0]).not.toBeNull()
      }
      for (const peer of peers) {
        peer.log.close()
      }
    }
    expect(winners.size).toBe(2)
  })
})

describe('準備', () => {
  it('全員が同じ席順・同じ山札になり、手札は本人だけが読める', async () => {
    const id = await setup()
    const views = await Promise.all(peers.map(peer => viewOf(peer, id)))
    expect(views[0]).toMatchObject({ status: 'active', violation: null })
    expect(views[1]).toEqual(views[0])
    expect(views[2]).toEqual(views[0])
    expect(views[0]!.players.map(player => player.key)).toEqual(peers.map(peer => peer.identity.publicKey))
    expect(waitingSeats(views[0]!)).toEqual([0])

    const cards = base.hands.flatMap(hand => [...hand.values()].map(opened => opened.card))
    expect(new Set(cards).size).toBe(30)
    // 他の人の秘密では開けない
    expect(await openDeal(views[0]!, 0, 1, base.secrets[1]!)).toBeNull()
    // 鍵も、他の人の手札の内容も、ログには現れない
    const log = base.raws.join('\n')
    for (const { keys } of base.hands.flatMap(hand => [...hand.values()])) {
      expect(keys.some(key => log.includes(key))).toBe(false)
    }
    for (const secret of base.secrets) {
      expect(log).not.toContain(secret.deck)
    }
  })

  it('全員が封筒を出すまで開けられず、違う数は出せない', async () => {
    const id = await setup(DONE.envelope - 1)
    const view = await viewOf(peers[0]!, id)
    const done = view.players.findIndex((_, seat) => view.setup.envelopes[seat] !== null)
    const peer = peers.find(item => item.identity.publicKey === view.players[done]!.key)!
    await expect(act(peer, id, { type: 'open', number: 'x' })).rejects.toThrow('too early')
    for (const item of peers) {
      item.log.close()
    }
    await setup(DONE.envelope)
    await expect(act(peers[0]!, id, { type: 'open', number: 'x' })).rejects.toThrow('does not match the envelope')
  })

  it('順番違いのシャッフルと、カードが重複した山札は違反', async () => {
    const id = await setup(DONE.open)
    const { setup: { decks } } = await fullView()
    await expect(act(peers[1]!, id, { type: 'shuffle', deck: decks[0]! })).rejects.toThrow('out of turn')
    await expect(act(peers[0]!, id, { type: 'rekey', deck: decks[0]! })).rejects.toThrow('out of turn')
    const deck = [...parseDeck(decks[0]!)!]
    deck[1] = deck[0]!
    await expect(act(peers[0]!, id, { type: 'shuffle', deck: encodeValues(deck) })).rejects.toThrow('deck is invalid')
    await expect(act(peers[0]!, id, { type: 'shuffle', deck: decks[0]!.slice(256) })).rejects.toThrow('deck is invalid')
  })

  it('偽の鍵を配られたら、受取人が気づいて全員のゲームが止まる', async () => {
    const id = await setup(DONE.deal - 1)
    const view = await viewOf(peers[0]!, id)
    const [seat] = waitingSeats(view)
    const step = await prepareSetup(view, seat!, base.secrets[seat!]!)
    const to = (seat! + 1) % 3
    if (step.type === 'deal') {
      const context = JSON.stringify([id, view.start, 1, view.players[seat!]!.key, view.players[to]!.key])
      const fake = JSON.stringify(Array.from({ length: 10 }, () => 'A'.repeat(43)))
      step.boxes[to] = await sealBox(fake, base.secrets[seat!]!.boxPrivateKey, view.setup.boxKeys[to]!, context)
    }
    await act(peers[seat!]!, id, step)
    await settle(id, DONE.deal)
    const dealt = await viewOf(peers[to]!, id)
    expect(await openDeal(dealt, to, 1, base.secrets[to]!)).toBeNull()
    await peers[to]!.log.append(id, { type: 'report' }, async () => {})
    await settle(id, DONE.deal + 1)
    expect(await viewOf(peers[seat!]!, id)).toMatchObject({ status: 'broken', violation: expect.stringContaining('could not open') })
  })

  it('配り終える前の行動と、早すぎる・余分な公開は違反', async () => {
    const id = await setup(DONE.rekey)
    await expect(act(peers[0]!, id, playFirst())).rejects.toThrow('have not been dealt')
    for (const peer of peers) {
      peer.log.close()
    }
    await setup()
    await expect(act(peers[0]!, id, { type: 'disclose', secret: base.secrets[0]!.deck })).rejects.toThrow('too early')
    await expect(act(peers[0]!, id, { type: 'deal', round: 2, boxes: [null, 'x', 'x'] })).rejects.toThrow('wrong time')
  })
})

describe('違反', () => {
  it('手札と違うカードを出すとゲームが止まる', async () => {
    const id = await setup()
    const [[slot, { keys }], [, other]] = [...base.hands[0]!] as [[number, OpenedCard], [number, OpenedCard]]
    const lie = action({ type: 'play', slot, card: other.card, keys })
    await expect(act(peers[0]!, id, lie)).rejects.toThrow('card does not match the deck')
    await expect(act(peers[0]!, id, action({ type: 'play', slot, card: other.card, keys: other.keys }))).rejects.toThrow('does not match')

    // 検査を外したクライアントが書き込んだ場合
    await peers[0]!.log.append(id, lie, async () => {})
    await settle(id, DONE.deal + 1)
    const result = await viewOf(peers[1]!, id)
    expect(result.status).toBe('broken')
    expect(result).toMatchObject({ violation: 'card does not match the deck', violator: result.players[0]!.name })
  })

  it('人によって違う行動を見せると、分岐として検知する', async () => {
    const id = await setup()
    const entries = peers[0]!.log.entriesOf(id)
    const prev = entries.findLast(entry => entry.author === peers[0]!.identity.publicKey)!.hash
    const heads = entries.filter(entry => entry.hash !== prev).map(entry => entry.hash)
    const forks = await Promise.all([...base.hands[0]!].slice(0, 2).map(([slot, opened]) =>
      sealEntry(peers[0]!.identity, { game: id, prev, heads, payload: action({ type: 'play', slot, ...opened }) })))
    const view = await replay(id, [...entries, ...forks])
    expect(view.violation).toContain('conflicting actions by the same player')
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
    await settle(id, DONE.deal + 1)
    const view = await viewOf(peers[0]!, id)
    expect(view).toMatchObject({ status: 'canceled', canceledBy: 2, violation: null })
    expect(waitingSeats(view)).toEqual([])
  })

  it('中止と同時の行動は違反にならず、全員が同じ結果になる', async () => {
    const id = await setup()
    const entries = peers[0]!.log.entriesOf(id)
    const linksOf = (peer: Peer) => {
      const prev = entries.findLast(entry => entry.author === peer.identity.publicKey)!.hash
      return { game: id, prev, heads: entries.filter(entry => entry.hash !== prev).map(entry => entry.hash) }
    }
    const rotate = (heads: string[], at: number) => [...heads.slice(at), ...heads.slice(0, at)]
    const { heads, ...links } = linksOf(peers[0]!)
    const other = linksOf(peers[1]!)
    // 並び順はハッシュで決まるので、両方の heads の順番を変えて、両方の順序が現れるまで繰り返す
    const played = new Set<boolean>()
    for (let i = 0; i < 200 && played.size < 2; i++) {
      const at = i % heads.length
      const canceled = await sealEntry(peers[1]!.identity, { ...other, heads: rotate(other.heads, at), payload: cancel })
      const [slot, opened] = [...base.hands[0]!][Math.floor(i / heads.length) % 10]!
      const payload = action({ type: 'play', slot, ...opened })
      const move = await sealEntry(peers[0]!.identity, { ...links, heads: rotate(heads, at), payload })
      const view = await replay(id, [...entries, canceled, move]) as GameView
      expect(view).toMatchObject({ status: 'canceled', canceledBy: 1, violation: null })
      expect(await replay(id, [move, canceled, ...entries])).toEqual(view)
      played.add(view.history.some(item => item.payload.type === 'action'))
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
    await act(peers[0]!, id, playFirst(card => CARDS[card]!.kind === 'sealed'))
    await settle(id, DONE.deal + 1)
    const now = await viewOf(peers[0]!, id)
    await Promise.all(amounts.map(async (amount, seat) =>
      act(peers[seat]!, id, { type: 'commit', hash: await commitmentOf(now, seat, amount, `n${seat}`) })))
  }

  it('全員が出してから公開し、最高額が落札する', async () => {
    const id = await setup()
    await commitAll(id, [5, 30, 20])
    await settle(id, DONE.deal + 4)
    await Promise.all([5, 30, 20].map((amount, seat) =>
      act(peers[seat]!, id, { type: 'reveal', amount, nonce: `n${seat}` })))
    await settle(id, DONE.deal + 7)
    const views = await Promise.all(peers.map(peer => viewOf(peer, id)))
    expect(views[0]!.state.money).toEqual([130, 70, 100])
    expect(views[0]!.commits).toEqual([null, null, null])
    expect(views[1]).toEqual(views[0])
    expect(views[2]).toEqual(views[0])
  })

  it('全員が出す前の公開と、出した額と違う公開は違反', async () => {
    const id = await setup()
    await commitAll(id, [5, 30, 20])
    await expect(act(peers[1]!, id, { type: 'reveal', amount: 30, nonce: 'n1' })).rejects.toThrow('too early')
    await settle(id, DONE.deal + 4)
    await expect(act(peers[1]!, id, { type: 'reveal', amount: 31, nonce: 'n1' })).rejects.toThrow('does not match')
  })
})

describe('通しプレイ', () => {
  /** 待たれている人の行動を1つ決める */
  async function decide (view: GameView, seat: Seat, hand: Map<number, OpenedCard>, rand: () => number): Promise<Payload> {
    const { phase, money, hands } = view.state
    const raise = (over: number) => over + 1 + Math.floor(rand() * 9)
    switch (phase.type) {
      case 'play': {
        const slot = hands[seat]![Math.floor(rand() * hands[seat]!.length)]!
        return action({ type: 'play', slot, ...hand.get(slot)! })
      }
      case 'addSecond': {
        const slot = hands[seat]!.find(s => {
          const card = CARDS[hand.get(s)!.card]!
          return card.artist === CARDS[phase.card]!.artist && card.kind !== 'double'
        })
        return action(slot === undefined ? { type: 'declineSecond' } : { type: 'addSecond', slot, ...hand.get(slot)! })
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
    const id = await setup()
    let count = DONE.deal
    const hands = base.hands.map(hand => new Map(hand))
    let opened = 1
    for (let turn = 1; ; turn++) {
      const view = await viewOf(peers[0]!, id)
      if (view.status === 'finished' && !view.setup.secrets.includes(null)) {
        break
      }
      expect(view.violation).toBeNull()
      if (dealtRounds(view).length > opened) {
        opened++
        for (const [seat, hand] of hands.entries()) {
          for (const [slot, card] of (await openDeal(view, seat, opened, base.secrets[seat]!))!) {
            hand.set(slot, card)
          }
        }
      }
      // 待たれている全員が、互いの行動を見ずに同時に行動する
      const setups = [0, 1, 2].filter(seat => pendingSetup(view, seat) !== null)
      const seats = setups.length > 0 ? setups : waitingSeats(view)
      expect(seats.length).toBeGreaterThan(0)
      const payloads: [Seat, Payload][] = []
      for (const seat of seats) {
        payloads.push([seat, setups.length > 0
          ? await prepareSetup(view, seat, base.secrets[seat]!)
          : await decide(view, seat, hands[seat]!, rand)])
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
    expect(opened).toBe(3)
    const { decks, secrets } = views[0]!.setup
    expect(await findBadStep(decks, secrets as string[])).toBeNull()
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
