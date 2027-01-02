import type { Reason } from './reasons'
import { type Artist, ARTISTS, type AuctionKind, CARDS, DEALS, INITIAL_MONEY, RANK_VALUES, ROUND_END_COUNT, ROUNDS } from './cards'

/**
 * モダンアートのルール。通信・乱数・時計に依存しない純粋な関数だけで構成する。
 *
 * 山札の中身は非公開なので、手札は「山札の何番目か」(slot)で管理し、カードの内容は
 * 出されたときに行動から受け取る。slot とカードの対応が正しいかは、このファイルでは
 * 検証できない(呼び出し側の責任)。
 */

/** 席番号(0 始まり)。番号が増える方向が時計回り */
export type Seat = number

export interface Bid {
  seat: Seat
  amount: number
}

export type Action
  = | { type: 'play', slot: number, card: number }
  /** ダブルオークションの2枚目を出す / 出さない */
    | { type: 'addSecond', slot: number, card: number }
    | { type: 'declineSecond' }
  /** 公開競り。行き違いを判別するため、どの入札を見て行動したか(target)を含める */
    | { type: 'openBid', amount: number, target: Bid }
    | { type: 'openPass', target: Bid }
  /** 一声 */
    | { type: 'bid', amount: number }
  /** 入札。全員分のハッシュが出そろった後に公開された金額 */
    | { type: 'sealedBid', amount: number }
  /** 指し値 */
    | { type: 'setPrice', price: number }
    | { type: 'buy' }
  /** 一声・指し値のパス */
    | { type: 'pass' }

interface Lot {
  auctioneer: Seat
  /** 競りにかけるカード番号(1〜2枚) */
  cards: number[]
}

export type Phase
  = | { type: 'play', turn: Seat }
    | { type: 'addSecond', first: Seat, card: number, turn: Seat }
  /** bids の先頭は、誰も入札しなければ競売人が0で獲得することを表す仮の入札 */
    | Lot & { type: 'open', bids: Bid[], passes: { seat: Seat, target: Bid }[] }
    | Lot & { type: 'onceAround', turn: Seat, high: Bid }
    | Lot & { type: 'sealed', amounts: (number | null)[] }
    | Lot & { type: 'fixedPrice', turn: Seat, price: number | null }
    | { type: 'finished', winners: Seat[] }

export interface GameState {
  /** 1 始まり */
  round: number
  money: number[]
  /** 席ごとの手札(山札の位置) */
  hands: number[][]
  /** 次に配る山札の位置 */
  nextSlot: number
  /** これまでに出されたカード番号 */
  revealed: number[]
  /** このラウンドで出された枚数 */
  played: Record<Artist, number>
  /** このラウンドで獲得したカード番号 */
  collections: number[][]
  /** ラウンドごとの評価額 */
  values: Record<Artist, number>[]
  phase: Phase
}

export type ActionResult
  = | { status: 'applied', state: GameState }
  /** 行き違いで無効になった入札・パス。違反ではないが、state は更新される */
    | { status: 'stale', state: GameState }
    | { status: 'violation', reason: Reason }

class RuleViolation extends Error {
  constructor (readonly reason: Reason) {
    super(reason)
  }
}

function check (condition: boolean, reason: Reason): asserts condition {
  if (!condition) {
    throw new RuleViolation(reason)
  }
}

function emptyCounts (): Record<Artist, number> {
  return { liteMetal: 0, yoko: 0, christinP: 0, karlGitter: 0, krypto: 0 }
}

function sameBid (a: Bid, b: Bid): boolean {
  return a.seat === b.seat && a.amount === b.amount
}

/** 競売人から時計回りに数えた距離(競売人自身は 0) */
function distance (state: GameState, auctioneer: Seat, seat: Seat): number {
  const n = state.money.length
  return (seat - auctioneer + n) % n
}

/** a が b に勝つか。同額なら競売人から時計回りに近い方が勝つ */
function beats (state: GameState, auctioneer: Seat, a: Bid, b: Bid): boolean {
  return a.amount === b.amount
    ? distance(state, auctioneer, a.seat) < distance(state, auctioneer, b.seat)
    : a.amount > b.amount
}

function highest (state: GameState, auctioneer: Seat, bids: Bid[]): Bid {
  return bids.reduce((high, bid) => beats(state, auctioneer, bid, high) ? bid : high)
}

function leftOf (state: GameState, seat: Seat): Seat {
  return (seat + 1) % state.money.length
}

/** 公開競りで、現在の最高入札を返す */
export function currentOpenBid (state: GameState): Bid | undefined {
  const { phase } = state
  return phase.type === 'open' ? highest(state, phase.auctioneer, phase.bids) : undefined
}

export function createGame (players: number, startSeat: Seat = 0): GameState {
  if (!DEALS[players]) {
    throw new RangeError(`players must be 3-5, got ${players}`)
  }
  if (!Number.isInteger(startSeat) || startSeat < 0 || startSeat >= players) {
    throw new RangeError(`invalid startSeat: ${startSeat}`)
  }
  const state: GameState = {
    round: 1,
    money: Array.from({ length: players }, () => INITIAL_MONEY),
    hands: Array.from({ length: players }, () => []),
    nextSlot: 0,
    revealed: [],
    played: emptyCounts(),
    collections: Array.from({ length: players }, () => []),
    values: [],
    phase: { type: 'play', turn: startSeat },
  }
  deal(state)
  return state
}

/**
 * 行動を1つ適用した新しい状態を返す。引数の state は変更しない。
 *
 * 同時に起こりうる行動(公開競り・入札)は、適用順が違っても同じ結果になる。
 * ただし、同じ人の行動の順番と、target の入札が先に適用されることは前提とする。
 */
export function applyAction (state: GameState, seat: Seat, action: Action): ActionResult {
  const next = structuredClone(state)
  try {
    check(Number.isInteger(seat) && seat >= 0 && seat < next.money.length, 'unknown seat')
    const stale = perform(next, seat, action)
    return { status: stale ? 'stale' : 'applied', state: next }
  } catch (error) {
    if (error instanceof RuleViolation) {
      return { status: 'violation', reason: error.reason }
    }
    throw error
  }
}

/** state を直接更新する。行き違いで無効なら true を返す */
function perform (state: GameState, seat: Seat, action: Action): boolean {
  const { phase } = state

  switch (action.type) {
    case 'play': {
      check(phase.type === 'play', 'not in play phase')
      check(phase.turn === seat, 'not your turn')
      const { artist, kind } = revealCard(state, seat, action)
      if (state.played[artist] >= ROUND_END_COUNT) {
        endRound(state, seat)
      } else if (kind === 'double') {
        state.phase = { type: 'addSecond', first: seat, card: action.card, turn: seat }
        skipEmptyHands(state)
      } else {
        startAuction(state, seat, [action.card], kind)
      }
      return false
    }

    case 'addSecond': {
      check(phase.type === 'addSecond', 'not waiting for a second card')
      check(phase.turn === seat, 'not your turn')
      const { artist, kind } = revealCard(state, seat, action)
      check(artist === CARDS[phase.card]!.artist, 'second card must be by the same artist')
      check(kind !== 'double', 'second card must not be a double auction')
      if (state.played[artist] >= ROUND_END_COUNT) {
        endRound(state, seat)
      } else {
        startAuction(state, seat, [phase.card, action.card], kind)
      }
      return false
    }

    case 'declineSecond': {
      check(phase.type === 'addSecond', 'not waiting for a second card')
      check(phase.turn === seat, 'not your turn')
      advanceSecond(state)
      skipEmptyHands(state)
      return false
    }

    case 'openBid': {
      check(phase.type === 'open', 'not in open auction')
      checkOpenTarget(state, seat, action.target)
      checkAmount(state, seat, action.amount)
      check(action.amount > action.target.amount, 'bid must be higher than the target')
      const bid: Bid = { seat, amount: action.amount }
      phase.bids.push(bid)
      return !sameBid(highest(state, phase.auctioneer, phase.bids), bid)
    }

    case 'openPass': {
      check(phase.type === 'open', 'not in open auction')
      checkOpenTarget(state, seat, action.target)
      const { seat: targetSeat, amount } = action.target
      phase.passes.push({ seat, target: { seat: targetSeat, amount } })
      const high = highest(state, phase.auctioneer, phase.bids)
      if (!sameBid(high, action.target)) {
        return true
      }
      // パスした入札より上は狙えないので、全員がパスした時点で結果は覆らない
      const passed = phase.passes.filter(pass => sameBid(pass.target, high)).length
      if (passed === state.money.length - 1) {
        sell(state, phase, high)
      }
      return false
    }

    case 'bid': {
      check(phase.type === 'onceAround', 'not in once-around auction')
      check(phase.turn === seat, 'not your turn')
      checkAmount(state, seat, action.amount)
      check(action.amount > phase.high.amount, 'bid must be higher than the current bid')
      phase.high = { seat, amount: action.amount }
      advanceOnceAround(state, phase)
      return false
    }

    case 'sealedBid': {
      check(phase.type === 'sealed', 'not in sealed auction')
      check(phase.amounts[seat] === null, 'already bid')
      checkAmount(state, seat, action.amount)
      phase.amounts[seat] = action.amount
      if (phase.amounts.every(amount => amount !== null)) {
        const bids = phase.amounts.map((amount, i) => ({ seat: i, amount }))
        sell(state, phase, highest(state, phase.auctioneer, bids))
      }
      return false
    }

    case 'setPrice': {
      check(phase.type === 'fixedPrice' && phase.price === null, 'not waiting for a price')
      check(phase.auctioneer === seat, 'not the auctioneer')
      // 誰も買わなければ自分で買うため、所持金を超える値は付けられない
      checkAmount(state, seat, action.price)
      phase.price = action.price
      phase.turn = leftOf(state, seat)
      return false
    }

    case 'buy': {
      check(phase.type === 'fixedPrice' && phase.price !== null, 'nothing to buy')
      check(phase.turn === seat, 'not your turn')
      checkAmount(state, seat, phase.price)
      sell(state, phase, { seat, amount: phase.price })
      return false
    }

    case 'pass': {
      if (phase.type === 'onceAround') {
        check(phase.turn === seat, 'not your turn')
        advanceOnceAround(state, phase)
        return false
      }
      check(phase.type === 'fixedPrice' && phase.price !== null, 'nothing to pass on')
      check(phase.turn === seat, 'not your turn')
      phase.turn = leftOf(state, seat)
      if (phase.turn === phase.auctioneer) {
        sell(state, phase, { seat: phase.auctioneer, amount: phase.price })
      }
      return false
    }

    default: {
      // 他の参加者から届いた不正な形式の行動も、ここで違反になる
      throw new RuleViolation('unknown action')
    }
  }
}

function checkAmount (state: GameState, seat: Seat, amount: number): void {
  check(Number.isSafeInteger(amount) && amount >= 0, 'invalid amount')
  check(amount <= state.money[seat]!, 'not enough money')
}

/** 公開競りで、seat が target を見て行動することが許されるか */
function checkOpenTarget (state: GameState, seat: Seat, target: Bid): void {
  const { phase } = state
  check(phase.type === 'open', 'not in open auction')
  check(phase.bids.some(bid => sameBid(bid, target)), 'unknown target bid')
  // 自分の入札が最高額の間は行動できない(自分の最新の入札は必ず見えているため)
  const own = phase.bids.findLast(bid => bid.seat === seat)
  check(!own || beats(state, phase.auctioneer, target, own), 'target does not beat your own bid')
  // 一度パスした入札と、それ以下の入札に対しては行動できない
  check(
    phase.passes.every(pass => pass.seat !== seat || beats(state, phase.auctioneer, target, pass.target)),
    'already passed',
  )
}

/** 手札から1枚を場に出す */
function revealCard (state: GameState, seat: Seat, { slot, card }: { slot: number, card: number }) {
  const index = state.hands[seat]!.indexOf(slot)
  check(index !== -1, 'card is not in your hand')
  const info = CARDS[card]
  check(info !== undefined, 'unknown card')
  check(!state.revealed.includes(card), 'card has already been played')
  state.hands[seat]!.splice(index, 1)
  state.revealed.push(card)
  state.played[info.artist]++
  return info
}

function startAuction (state: GameState, auctioneer: Seat, cards: number[], kind: Exclude<AuctionKind, 'double'>): void {
  const lot: Lot = { auctioneer, cards }
  const initial: Bid = { seat: auctioneer, amount: 0 }
  switch (kind) {
    case 'open': {
      state.phase = { ...lot, type: 'open', bids: [initial], passes: [] }
      break
    }
    case 'onceAround': {
      state.phase = { ...lot, type: 'onceAround', turn: leftOf(state, auctioneer), high: initial }
      break
    }
    case 'sealed': {
      state.phase = { ...lot, type: 'sealed', amounts: state.money.map(() => null) }
      break
    }
    case 'fixedPrice': {
      state.phase = { ...lot, type: 'fixedPrice', turn: auctioneer, price: null }
      break
    }
  }
}

/** 一声の手番を進める。競売人は最後に行動する */
function advanceOnceAround (state: GameState, phase: Extract<Phase, { type: 'onceAround' }>): void {
  if (phase.turn === phase.auctioneer) {
    sell(state, phase, phase.high)
  } else {
    phase.turn = leftOf(state, phase.turn)
  }
}

/** ダブルオークションの2枚目を出す権利を左隣へ移す。一周したら最初の出品者が無料で獲得する */
function advanceSecond (state: GameState): void {
  const { phase } = state
  if (phase.type !== 'addSecond') {
    return
  }
  phase.turn = leftOf(state, phase.turn)
  if (phase.turn === phase.first) {
    state.collections[phase.first]!.push(phase.card)
    nextTurn(state, phase.first)
  }
}

/** 手札が0枚の人は2枚目を出せないので飛ばす */
function skipEmptyHands (state: GameState): void {
  while (state.phase.type === 'addSecond' && state.hands[state.phase.turn]!.length === 0) {
    advanceSecond(state)
  }
}

/** 落札の精算。競売人自身が落札した場合、代金は銀行へ戻る */
function sell (state: GameState, { auctioneer, cards }: Lot, { seat, amount }: Bid): void {
  state.money[seat]! -= amount
  if (seat !== auctioneer) {
    state.money[auctioneer]! += amount
  }
  state.collections[seat]!.push(...cards)
  nextTurn(state, auctioneer)
}

/** last の左隣から、手札のある人に手番を移す。誰も手札がなければラウンドを終える */
function nextTurn (state: GameState, last: Seat): void {
  let turn = last
  for (let i = 0; i < state.money.length; i++) {
    turn = leftOf(state, turn)
    if (state.hands[turn]!.length > 0) {
      state.phase = { type: 'play', turn }
      return
    }
  }
  endRound(state, last)
}

function deal (state: GameState): void {
  const count = DEALS[state.money.length]![state.round - 1]!
  for (const hand of state.hands) {
    for (let i = 0; i < count; i++) {
      hand.push(state.nextSlot++)
    }
  }
}

/** 絵1枚の値段。values は、その画家の第1ラウンドから今回までの評価額 */
export function priceOf (values: readonly number[]): number {
  // 今回ランク外の画家は、過去の評価があっても 0 になる
  return values.at(-1) ? values.reduce((sum, value) => sum + value, 0) : 0
}

/** ルール説明のための計算例。ranks は、ある画家のラウンドごとの順位 */
export function priceExample (ranks: readonly number[]) {
  const values = ranks.map(rank => RANK_VALUES[rank - 1] ?? 0)
  return ranks.map((rank, i) => {
    const past = values.slice(0, i + 1)
    const price = priceOf(past)
    return { rank, value: values[i]!, price, formula: price > 0 && i > 0 ? `${past.join(' + ')} = ` : '' }
  })
}

/** last は最後にカードを出した人。次のラウンドはその左隣から始まる */
function endRound (state: GameState, last: Seat): void {
  const values = emptyCounts()
  // toSorted は安定なので、同数なら ARTISTS の並び順が保たれる
  const ranking = ARTISTS
    .filter(artist => state.played[artist] > 0)
    .toSorted((a, b) => state.played[b] - state.played[a])
    .slice(0, RANK_VALUES.length)
  for (const [i, artist] of ranking.entries()) {
    values[artist] = RANK_VALUES[i]!
  }
  state.values.push(values)

  for (const [seat, cards] of state.collections.entries()) {
    for (const card of cards) {
      state.money[seat]! += priceOf(state.values.map(value => value[CARDS[card]!.artist]))
    }
  }

  state.played = emptyCounts()
  state.collections = state.money.map(() => [])

  if (state.round === ROUNDS) {
    const max = Math.max(...state.money)
    state.phase = {
      type: 'finished',
      winners: state.money.flatMap((money, seat) => money === max ? [seat] : []),
    }
    return
  }
  state.round++
  deal(state)
  nextTurn(state, last)
}
