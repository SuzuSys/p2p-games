import { describe, expect, it } from 'vitest'
import { type Artist, ARTISTS, AUCTION_KINDS, CARDS, countCards, DEALS } from '../cards'
import { type Action, applyAction, createGame, currentOpenBid, type GameState, priceExample, type Seat } from '../engine'
import { find, none, play, run, type Step } from './helpers'

function reasonOf (state: GameState, seat: Seat, action: Action): string | undefined {
  const result = applyAction(state, seat, action)
  return result.status === 'violation' ? result.reason : undefined
}

const passes = (...seats: Seat[]): Step[] => seats.map(seat => [seat, { type: 'pass' }])

describe('カードと配札', () => {
  it('70枚の内訳がルールと一致する', () => {
    expect(CARDS).toHaveLength(70)
    expect(ARTISTS.map(a => CARDS.filter(c => c.artist === a).length)).toEqual([12, 13, 14, 15, 16])
    expect(AUCTION_KINDS.map(k => CARDS.filter(c => c.kind === k).length)).toEqual([15, 14, 14, 15, 12])
  })

  it.each([3, 4, 5])('%i人に重複なく配る', players => {
    const state = createGame(players)
    expect(state.hands.map(h => h.length)).toEqual(Array.from({ length: players }, () => DEALS[players]![0]))
    expect(new Set(state.hands.flat()).size).toBe(state.nextSlot)
  })

  it('対応していない人数は拒否する', () => {
    expect(() => createGame(2)).toThrow(RangeError)
    expect(() => createGame(6)).toThrow(RangeError)
  })
})

describe('枚数の表', () => {
  it('画家ごとの枚数が、方式ごとの合計と一致する', () => {
    expect(ARTISTS.map(artist => countCards(artist))).toEqual([12, 13, 14, 15, 16])
    for (const artist of ARTISTS) {
      expect(AUCTION_KINDS.reduce((sum, kind) => sum + countCards(artist, kind), 0)).toBe(countCards(artist))
    }
    expect(AUCTION_KINDS.map(kind => ARTISTS.reduce((sum, artist) => sum + countCards(artist, kind), 0))).toEqual([15, 14, 14, 15, 12])
  })
})

describe('カードを出す', () => {
  const state = createGame(3)
  const card = find(state, 'yoko', 'open')

  it('手番でない人・持っていないカードは違反', () => {
    expect(reasonOf(state, 1, { type: 'play', slot: state.hands[1]![0]!, card })).toBe('not your turn')
    expect(reasonOf(state, 0, { type: 'play', slot: state.hands[1]![0]!, card })).toBe('card is not in your hand')
  })

  it('同じカードは二度出せない', () => {
    const next = run(play(state, 0, 'yoko', 'fixedPrice'), [0, { type: 'setPrice', price: 0 }], ...passes(1, 2))
    expect(reasonOf(next, 1, { type: 'play', slot: next.hands[1]![0]!, card: next.revealed[0]! })).toBe('card has already been played')
  })

  it('元の状態を変更しない', () => {
    const before = structuredClone(state)
    play(state, 0, 'yoko', 'open')
    expect(state).toEqual(before)
  })

  it('未知の行動は違反', () => {
    expect(reasonOf(state, 0, { type: 'hack' } as unknown as Action)).toBe('unknown action')
  })
})

describe('公開競り', () => {
  const start = play(createGame(4), 0, 'yoko', 'open')

  it('最高額以外の全員がパスしたら落札し、代金は競売人へ渡る', () => {
    const high = { seat: 2, amount: 30 }
    const state = run(
      start,
      [2, { type: 'openBid', amount: 30, target: none(0) }],
      [0, { type: 'openPass', target: high }],
      [1, { type: 'openPass', target: high }],
      [3, { type: 'openPass', target: high }],
    )
    expect(state.money).toEqual([130, 100, 70, 100])
    expect(state.collections[2]).toHaveLength(1)
    expect(state.phase).toEqual({ type: 'play', turn: 1 })
  })

  it('誰も入札しなければ競売人が無料で獲得する', () => {
    const state = run(start, ...[1, 2, 3].map((seat): Step => [seat, { type: 'openPass', target: none(0) }]))
    expect(state.money).toEqual([100, 100, 100, 100])
    expect(state.collections[0]).toHaveLength(1)
  })

  it('値が上がったら以前のパスは無効になる', () => {
    const state = run(
      start,
      [1, { type: 'openPass', target: none(0) }],
      [2, { type: 'openPass', target: none(0) }],
      [3, { type: 'openBid', amount: 5, target: none(0) }],
      [1, { type: 'openBid', amount: 6, target: { seat: 3, amount: 5 } }],
    )
    expect(currentOpenBid(state)).toEqual({ seat: 1, amount: 6 })
  })

  it('行き違いの低い入札とパスは違反ではなく stale になる', () => {
    const state = run(start, [1, { type: 'openBid', amount: 20, target: none(0) }])
    expect(applyAction(state, 2, { type: 'openBid', amount: 10, target: none(0) }).status).toBe('stale')
    expect(applyAction(state, 2, { type: 'openPass', target: none(0) }).status).toBe('stale')
  })

  it('同時の同額入札は、届いた順によらず競売人に近い人が優先', () => {
    const a: Step = [1, { type: 'openBid', amount: 10, target: none(0) }]
    const b: Step = [3, { type: 'openBid', amount: 10, target: none(0) }]
    expect(currentOpenBid(run(start, a, b))).toEqual({ seat: 1, amount: 10 })
    expect(currentOpenBid(run(start, b, a))).toEqual({ seat: 1, amount: 10 })
  })

  it('見えている入札と同額以下・所持金超過・実在しない対象は違反', () => {
    const state = run(start, [3, { type: 'openBid', amount: 10, target: none(0) }])
    const target = { seat: 3, amount: 10 }
    expect(reasonOf(state, 1, { type: 'openBid', amount: 10, target })).toBe('bid must be higher than the target')
    expect(reasonOf(state, 1, { type: 'openBid', amount: 101, target })).toBe('not enough money')
    expect(reasonOf(state, 1, { type: 'openBid', amount: 10.5, target })).toBe('invalid amount')
    expect(reasonOf(state, 1, { type: 'openPass', target: { seat: 2, amount: 9 } })).toBe('unknown target bid')
  })

  it('自分が最高額の間と、パスした入札に対しては行動できない', () => {
    const state = run(start, [3, { type: 'openBid', amount: 10, target: none(0) }])
    const target = { seat: 3, amount: 10 }
    expect(reasonOf(state, 3, { type: 'openBid', amount: 11, target })).toBe('target does not beat your own bid')
    const passed = run(state, [1, { type: 'openPass', target }])
    expect(reasonOf(passed, 1, { type: 'openBid', amount: 11, target })).toBe('already passed')
  })
})

describe('一声', () => {
  const start = play(createGame(3), 0, 'yoko', 'onceAround')

  it('左隣から1回ずつ行動し、競売人が最後', () => {
    const state = run(start, [1, { type: 'bid', amount: 10 }], [2, { type: 'pass' }], [0, { type: 'bid', amount: 11 }])
    // 競売人が落札した代金は銀行へ戻る
    expect(state.money).toEqual([89, 100, 100])
    expect(state.collections[0]).toHaveLength(1)
  })

  it('現在の最高額以下は違反', () => {
    const state = run(start, [1, { type: 'bid', amount: 10 }])
    expect(reasonOf(state, 2, { type: 'bid', amount: 10 })).toBe('bid must be higher than the current bid')
  })

  it('全員パスなら競売人が無料で獲得する', () => {
    const state = run(start, ...passes(1, 2, 0))
    expect(state.money).toEqual([100, 100, 100])
    expect(state.collections[0]).toHaveLength(1)
  })
})

describe('入札', () => {
  const start = play(createGame(3, 1), 1, 'yoko', 'sealed')
  const bid = (seat: Seat, amount: number): Step => [seat, { type: 'sealedBid', amount }]

  it('同額なら競売人から時計回りに近い人が落札し、公開順に依存しない', () => {
    const state = run(start, bid(0, 20), bid(1, 5), bid(2, 20))
    expect(state.money).toEqual([100, 120, 80])
    expect(run(start, bid(2, 20), bid(1, 5), bid(0, 20))).toEqual(state)
  })

  it('全員0なら競売人が無料で獲得する', () => {
    expect(run(start, bid(0, 0), bid(1, 0), bid(2, 0)).collections[1]).toHaveLength(1)
  })

  it('二度目の入札は違反', () => {
    expect(reasonOf(run(start, bid(0, 1)), 0, { type: 'sealedBid', amount: 2 })).toBe('already bid')
  })
})

describe('指し値', () => {
  const start = play(createGame(3), 0, 'yoko', 'fixedPrice')

  it('左隣から順に買える', () => {
    const state = run(start, [0, { type: 'setPrice', price: 25 }], [1, { type: 'pass' }], [2, { type: 'buy' }])
    expect(state.money).toEqual([125, 100, 75])
  })

  it('誰も買わなければ競売人がその値で銀行から買う', () => {
    const state = run(start, [0, { type: 'setPrice', price: 25 }], ...passes(1, 2))
    expect(state.money).toEqual([75, 100, 100])
    expect(state.collections[0]).toHaveLength(1)
  })

  it('所持金を超える値は付けられない', () => {
    expect(reasonOf(start, 0, { type: 'setPrice', price: 101 })).toBe('not enough money')
  })
})

describe('ダブルオークション', () => {
  const start = play(createGame(3), 0, 'yoko', 'double')
  const decline = (seat: Seat): Step => [seat, { type: 'declineSecond' }]

  it('他の人が2枚目を出すと、その人が競売人になり売上も得る', () => {
    let state = play(run(start, decline(0)), 1, 'yoko', 'fixedPrice', 'addSecond')
    state = run(state, [1, { type: 'setPrice', price: 40 }], [2, { type: 'buy' }])
    expect(state.money).toEqual([100, 140, 60])
    expect(state.collections[2]).toHaveLength(2)
    expect(state.phase).toEqual({ type: 'play', turn: 2 })
  })

  it('誰も出さなければ最初の出品者が無料で獲得し、1枚分として数える', () => {
    const state = run(start, decline(0), decline(1), decline(2))
    expect(state.collections[0]).toHaveLength(1)
    expect(state.played.yoko).toBe(1)
    expect(state.phase).toEqual({ type: 'play', turn: 1 })
  })

  it('別の画家とダブルオークションは2枚目に出せない', () => {
    const slot = start.hands[0]![0]!
    expect(reasonOf(start, 0, { type: 'addSecond', slot, card: find(start, 'krypto', 'open') })).toBe('second card must be by the same artist')
    expect(reasonOf(start, 0, { type: 'addSecond', slot, card: find(start, 'yoko', 'double') })).toBe('second card must not be a double auction')
  })
})

describe('ラウンド終了と換金', () => {
  /** 場の枚数と獲得カードを直接設定した状態 */
  function prepare (played: Partial<Record<Artist, number>>, owned: [Seat, Artist][], extra: Partial<GameState> = {}): GameState {
    const state = { ...createGame(3), ...extra }
    Object.assign(state.played, played)
    for (const [seat, artist] of owned) {
      state.collections[seat]!.push(CARDS.findIndex(c => c.artist === artist))
    }
    return state
  }

  it('5枚目が出たら競りをせず終了し、同数は左の画家が上位', () => {
    const state = play(
      prepare({ krypto: 4, karlGitter: 2, yoko: 2, liteMetal: 2 }, [[0, 'krypto'], [1, 'liteMetal'], [1, 'yoko'], [2, 'karlGitter']]),
      0, 'krypto', 'open',
    )
    expect(state.values[0]).toEqual({ krypto: 30, liteMetal: 20, yoko: 10, christinP: 0, karlGitter: 0 })
    expect(state.money).toEqual([130, 130, 100])
    expect(state.round).toBe(2)
    expect(state.hands.map(h => h.length)).toEqual([15, 16, 16])
    expect(state.collections).toEqual([[], [], []])
    expect(state.phase).toEqual({ type: 'play', turn: 1 })
  })

  it('ダブルオークションの2枚目が5枚目なら、2枚とも競らずに終了', () => {
    let state = play(prepare({ krypto: 3 }, []), 0, 'krypto', 'double')
    state = play(run(state, [0, { type: 'declineSecond' }]), 1, 'krypto', 'open', 'addSecond')
    expect(state.round).toBe(2)
    expect(state.money).toEqual([100, 100, 100])
    expect(state.phase).toEqual({ type: 'play', turn: 2 })
  })

  it('過去の評価を合算し、今回ランク外の画家は0になる', () => {
    const past = { liteMetal: 30, yoko: 20, christinP: 10, karlGitter: 0, krypto: 0 }
    const state = play(
      prepare({ krypto: 4, yoko: 3, karlGitter: 2, liteMetal: 1 }, [[0, 'yoko'], [1, 'liteMetal'], [2, 'krypto']], { round: 2, values: [past] }),
      0, 'krypto', 'open',
    )
    expect(state.money).toEqual([140, 100, 130])
  })

  it('ルール説明の計算例が、実際の換金と一致する', () => {
    const example = priceExample([1, 4, 2])
    expect(example.map(item => item.price)).toEqual([30, 0, 50])
    expect(example.at(-1)!.formula).toBe('30 + 0 + 20 = ')

    const none = { liteMetal: 0, yoko: 0, christinP: 0, karlGitter: 0, krypto: 0 }
    const past = example.slice(0, 2).map(item => ({ ...none, yoko: item.value }))
    const state = play(prepare({ krypto: 4, yoko: 3 }, [[1, 'yoko']], { round: 3, values: past }), 0, 'krypto', 'open')
    expect(state.money[1]).toBe(100 + example.at(-1)!.price)
  })

  it('全員の手札がなくなったら終了し、最多の所持金の人全員が勝者になる', () => {
    let state = prepare({}, [], { round: 4, hands: [[0], [], []] })
    state = play(state, 0, 'yoko', 'double')
    // 手札のない人は飛ばされ、出品者が無料で獲得して 30 を得る
    expect(state.money).toEqual([130, 100, 100])
    expect(state.phase).toEqual({ type: 'finished', winners: [0] })
  })
})
