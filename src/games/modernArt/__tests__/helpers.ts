import { expect } from 'vitest'
import { type Artist, type AuctionKind, CARDS } from '../cards'
import { type Action, applyAction, type Bid, type GameState, type Seat } from '../engine'

export type Step = [Seat, Action]

export function run (state: GameState, ...steps: Step[]): GameState {
  for (const [seat, action] of steps) {
    const result = applyAction(state, seat, action)
    if (result.status === 'violation') {
      throw new Error(`${action.type} by ${seat}: ${result.reason}`)
    }
    state = result.state
  }
  return state
}

/** まだ出ていない、指定した種類のカードの番号 */
export function find (state: GameState, artist: Artist, kind: AuctionKind): number {
  const card = CARDS.findIndex((c, i) => c.artist === artist && c.kind === kind && !state.revealed.includes(i))
  expect(card).not.toBe(-1)
  return card
}

export function play (state: GameState, seat: Seat, artist: Artist, kind: AuctionKind, type: 'play' | 'addSecond' = 'play'): GameState {
  return run(state, [seat, { type, slot: state.hands[seat]![0]!, card: find(state, artist, kind) }])
}

export const none = (auctioneer: Seat): Bid => ({ seat: auctioneer, amount: 0 })
