import { describe, expect, it } from 'vitest'
import { CARDS } from '../cards'
import { type Bid, createGame, currentOpenBid, type GameState } from '../engine'
import { none, play, run, type Step } from './helpers'

/** テスト用の再現可能な乱数 */
function random (seed: number): (max: number) => number {
  return max => {
    seed = (seed * 48_271) % 2_147_483_647
    return seed % max
  }
}

function shuffled<T> (items: readonly T[], rand: (max: number) => number): T[] {
  const result = [...items]
  for (let i = result.length - 1; i > 0; i--) {
    const j = rand(i + 1)
    ;[result[i], result[j]] = [result[j]!, result[i]!]
  }
  return result
}

/** その場面で合法な行動を無作為に1つ選ぶ */
function randomStep (state: GameState, deck: number[], rand: (max: number) => number): Step {
  const { phase } = state
  switch (phase.type) {
    case 'play': {
      const slot = state.hands[phase.turn]![rand(state.hands[phase.turn]!.length)]!
      return [phase.turn, { type: 'play', slot, card: deck[slot]! }]
    }
    case 'addSecond': {
      const slot = state.hands[phase.turn]!.find(s => {
        const card = CARDS[deck[s]!]!
        return card.artist === CARDS[phase.card]!.artist && card.kind !== 'double'
      })
      return slot !== undefined && rand(2) === 0
        ? [phase.turn, { type: 'addSecond', slot, card: deck[slot]! }]
        : [phase.turn, { type: 'declineSecond' }]
    }
    case 'open': {
      const target = currentOpenBid(state)!
      const seats = state.money.map((_, i) => i).filter(i =>
        i !== target.seat && !phase.passes.some(p => p.seat === i && p.target.seat === target.seat && p.target.amount === target.amount))
      const seat = seats[rand(seats.length)]!
      const amount = target.amount + 1 + rand(10)
      return amount <= state.money[seat]! && rand(3) === 0
        ? [seat, { type: 'openBid', amount, target }]
        : [seat, { type: 'openPass', target }]
    }
    case 'onceAround': {
      const amount = phase.high.amount + 1 + rand(10)
      return amount <= state.money[phase.turn]! && rand(2) === 0
        ? [phase.turn, { type: 'bid', amount }]
        : [phase.turn, { type: 'pass' }]
    }
    case 'sealed': {
      const seat = phase.amounts.indexOf(null)
      return [seat, { type: 'sealedBid', amount: rand(Math.min(40, state.money[seat]!) + 1) }]
    }
    case 'fixedPrice': {
      if (phase.price === null) {
        return [phase.auctioneer, { type: 'setPrice', price: rand(Math.min(40, state.money[phase.auctioneer]!) + 1) }]
      }
      return phase.price <= state.money[phase.turn]! && rand(2) === 0
        ? [phase.turn, { type: 'buy' }]
        : [phase.turn, { type: 'pass' }]
    }
    default: {
      throw new Error('game is finished')
    }
  }
}

describe('通しプレイ', () => {
  it.each([3, 4, 5])('%i人: 合法な行動だけなら必ず最後まで進み、カードと所持金に矛盾がない', players => {
    for (let seed = 1; seed <= 100; seed++) {
      const rand = random(seed)
      const deck = shuffled(CARDS.map((_, i) => i), rand)
      let state = createGame(players)
      let steps = 0
      while (state.phase.type !== 'finished') {
        state = run(state, randomStep(state, deck, rand))
        // expect は1回ごとに重いので、毎手の検査は条件式で行う
        if (!state.money.every(m => Number.isSafeInteger(m) && m >= 0)) {
          throw new Error(`seed ${seed}: invalid money ${state.money}`)
        }
        if (state.revealed.length + state.hands.flat().length !== state.nextSlot) {
          throw new Error(`seed ${seed}: card count mismatch`)
        }
        if (++steps >= 10_000) {
          throw new Error(`seed ${seed}: game does not finish`)
        }
      }
      expect(state.values).toHaveLength(4)
    }
  })

  it('公開競りは、同時に起きた行動の適用順によらず同じ結果になる', () => {
    const start = play(createGame(5), 0, 'yoko', 'open')
    const key = (bid: Bid) => `${bid.seat}:${bid.amount}`
    for (let seed = 1; seed <= 200; seed++) {
      const rand = random(seed)
      // 全員が同じ入札を見て、行き違いで行動する
      const concurrent = [1, 2, 3, 4].map((seat): Step => rand(3) === 0
        ? [seat, { type: 'openPass', target: none(0) }]
        : [seat, { type: 'openBid', amount: 1 + rand(4), target: none(0) }])
      const [a, b] = [1, 2].map(() => {
        const state = run(start, ...shuffled(concurrent, rand))
        if (state.phase.type !== 'open') {
          return state
        }
        const target = currentOpenBid(state)!
        const rest = [0, 1, 2, 3, 4].filter(seat => seat !== target.seat)
        const result = run(state, ...shuffled(rest, rand).map((seat): Step => [seat, { type: 'openPass', target }]))
        return { ...result, high: key(target) }
      })
      expect(a).toEqual(b)
      expect(a!.phase.type).toBe('play')
    }
  })
})
