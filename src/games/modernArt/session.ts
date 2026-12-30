import { z } from 'zod'
import { randomInt, sha256, shuffle } from '@/p2p/crypto'
import { type Entry, sortEntries } from '@/p2p/entry'
import { CARDS } from './cards'
import { type Action, applyAction, createGame, currentOpenBid, type GameState, type Seat } from './engine'

/**
 * 署名付き行動ログから、モダンアートの進行状況を計算する。
 *
 * 山札の並びは最初の行動にそのまま含まれるため、ログを読めば全員の手札が分かる。
 * (山札の暗号化で置き換える予定)
 */

const bidSchema = z.object({ seat: z.number(), amount: z.number() })

const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('play'), slot: z.number(), card: z.number() }),
  z.object({ type: z.literal('addSecond'), slot: z.number(), card: z.number() }),
  z.object({ type: z.literal('declineSecond') }),
  z.object({ type: z.literal('openBid'), amount: z.number(), target: bidSchema }),
  z.object({ type: z.literal('openPass'), target: bidSchema }),
  z.object({ type: z.literal('bid'), amount: z.number() }),
  z.object({ type: z.literal('setPrice'), price: z.number() }),
  z.object({ type: z.literal('buy') }),
  z.object({ type: z.literal('pass') }),
])

const startSchema = z.object({
  type: z.literal('start'),
  game: z.literal('modernArt'),
  version: z.literal(1),
  players: z.array(z.object({ key: z.string(), name: z.string() })).min(3).max(5),
  startSeat: z.number().int().min(0),
  /** 山札の位置ごとのカード番号 */
  deck: z.array(z.number()).length(CARDS.length),
}).refine(({ players, startSeat, deck }) =>
  startSeat < players.length
  && new Set(players.map(player => player.key)).size === players.length
  && CARDS.every((_, card) => deck.includes(card)))

const payloadSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('accept') }),
  /** 全員がそろう前に、自分の参加を取り消す。もう一度 accept できる */
  z.object({ type: z.literal('leave') }),
  z.object({ type: z.literal('action'), action: actionSchema }),
  /** 入札額のハッシュ。全員分がそろってから reveal で金額を公開する */
  z.object({ type: z.literal('commit'), hash: z.string() }),
  z.object({ type: z.literal('reveal'), amount: z.number(), nonce: z.string() }),
  /** ゲームを中止する。取り消せない */
  z.object({ type: z.literal('cancel') }),
])

export type Start = z.infer<typeof startSchema>
export type Payload = z.infer<typeof payloadSchema>

export interface HistoryItem {
  seat: Seat
  payload: Payload
  /** 行き違いで無効になった */
  stale: boolean
}

export interface GameView {
  id: string
  players: Start['players']
  /** ゲームを始めた席 */
  starter: Seat
  deck: number[]
  accepted: boolean[]
  /** inviting: 全員の参加を待っている。broken: 違反があり続行できない。canceled: 参加者が中止した */
  status: 'inviting' | 'active' | 'finished' | 'broken' | 'canceled'
  violation: string | null
  canceledBy: Seat | null
  state: GameState
  /** 進行中の入札で、各席が出したハッシュ */
  commits: (string | null)[]
  history: HistoryItem[]
  /** 参加者でない人が書き込んだ行動。ゲームには反映しない */
  outsiders: string[]
}

export function createStart (players: Start['players']): Start {
  return {
    type: 'start',
    game: 'modernArt',
    version: 1,
    players: shuffle(players),
    startSeat: randomInt(players.length),
    deck: shuffle(CARDS.map((_, card) => card)),
  }
}

/** 別の人・別の競りのハッシュを使い回せないよう、対象を特定する値も含める */
export function commitmentOf (view: GameView, seat: Seat, amount: number, nonce: string): Promise<string> {
  return sha256(JSON.stringify([view.id, view.state.revealed.length, seat, amount, nonce]))
}

/** 行動ログからゲームの状況を計算する。ゲームとして読めなければ null */
export async function replay (id: string, entries: readonly Entry[]): Promise<GameView | null> {
  const [first, ...rest] = sortEntries(entries).ordered
  if (!first || first.hash !== id) {
    return null
  }
  const start = startSchema.safeParse(first.payload)
  if (!start.success) {
    return null
  }
  const { players, startSeat, deck } = start.data
  const starter = players.findIndex(player => player.key === first.author)
  if (starter === -1) {
    return null
  }

  const view: GameView = {
    id,
    players,
    starter,
    deck,
    accepted: players.map((_, seat) => seat === starter),
    status: 'inviting',
    violation: null,
    canceledBy: null,
    state: createGame(players.length, startSeat),
    commits: players.map(() => null),
    history: [],
    outsiders: [],
  }
  const lastHash = new Map([[first.author, first.hash]])
  const byHash = new Map(entries.map(entry => [entry.hash, entry]))
  /** 各席の最新の参加 */
  const joins: (string | null)[] = players.map((_, seat) => seat === starter ? first.hash : null)
  /** 全員の参加を見たうえで行動している席 */
  const informed = new Set<Seat>()

  for (const entry of rest) {
    const seat = players.findIndex(player => player.key === entry.author)
    if (seat === -1) {
      view.outsiders.push(entry.hash)
      continue
    }
    const payload = payloadSchema.safeParse(entry.payload)
    let violation: string | null
    if (entry.prev !== (lastHash.get(entry.author) ?? null)) {
      // 同じ人の行動は必ず一列に並ぶ。分岐していれば、人によって違う行動を見せている
      violation = 'conflicting actions by the same player'
    } else if (payload.success) {
      const { type } = payload.data
      if (view.status === 'active' && !informed.has(seat) && sawAll(entry, joins, byHash)) {
        informed.add(seat)
      }
      if (type !== 'accept' && type !== 'leave' && type !== 'cancel' && !informed.has(seat)) {
        // 参加の取り消しと行き違いになり、まだ始まっていないゲームに対する行動
        view.history.push({ seat, payload: payload.data, stale: true })
        violation = null
      } else {
        violation = await step(view, seat, payload.data)
      }
      if (type === 'accept' && !view.history.at(-1)!.stale) {
        joins[seat] = entry.hash
      }
    } else {
      violation = 'unknown action'
    }
    if (violation !== null) {
      view.status = 'broken'
      view.violation = `${players[seat]!.name}: ${violation}`
      break
    }
    if (view.canceledBy !== null) {
      // 中止と行き違いになった行動を違反にしないよう、これより後は読まない
      break
    }
    lastHash.set(entry.author, entry.hash)
  }
  return view
}

/** entry の時点で、hashes の行動がすべて見えていたか */
function sawAll (entry: Entry, hashes: readonly (string | null)[], byHash: Map<string, Entry>): boolean {
  const seen = new Set<string>()
  const stack = [entry]
  while (stack.length > 0) {
    const { prev, heads } = stack.pop()!
    for (const hash of prev === null ? heads : [prev, ...heads]) {
      const next = byHash.get(hash)
      if (next && !seen.has(hash)) {
        seen.add(hash)
        stack.push(next)
      }
    }
  }
  return hashes.every(hash => hash !== null && seen.has(hash))
}

/** view を1手進める。違反ならその理由を返す */
async function step (view: GameView, seat: Seat, payload: Payload): Promise<string | null> {
  if (payload.type === 'cancel') {
    // 最後の行動と行き違いになった中止は、違反ではなく無効にする
    const stale = view.status === 'finished'
    if (!stale) {
      view.status = 'canceled'
      view.canceledBy = seat
    }
    view.history.push({ seat, payload, stale })
    return null
  }
  if (payload.type === 'accept' || payload.type === 'leave') {
    // 取り消しと行き違いで全員がそろうと、本人の見ていた状況とずれるので、違反ではなく無効にする
    const joining = payload.type === 'accept'
    const stale = view.status !== 'inviting' || view.accepted[seat] === joining
    if (!stale) {
      view.accepted[seat] = joining
      if (view.accepted.every(Boolean)) {
        view.status = 'active'
      }
    }
    view.history.push({ seat, payload, stale })
    return null
  }

  let action: Action
  switch (payload.type) {
    case 'commit': {
      if (view.state.phase.type !== 'sealed') {
        return 'not in sealed auction'
      }
      if (view.commits[seat] !== null) {
        return 'already bid'
      }
      view.commits[seat] = payload.hash
      view.history.push({ seat, payload, stale: false })
      return null
    }
    case 'reveal': {
      if (view.commits.includes(null)) {
        return 'revealed a bid too early'
      }
      if (view.commits[seat] !== await commitmentOf(view, seat, payload.amount, payload.nonce)) {
        return 'revealed bid does not match the committed one'
      }
      action = { type: 'sealedBid', amount: payload.amount }
      break
    }
    case 'action': {
      action = payload.action
      if ((action.type === 'play' || action.type === 'addSecond') && view.deck[action.slot] !== action.card) {
        return 'card does not match the deck'
      }
      break
    }
  }

  const result = applyAction(view.state, seat, action)
  if (result.status === 'violation') {
    return result.reason
  }
  view.state = result.state
  if (view.state.phase.type !== 'sealed') {
    view.commits.fill(null)
  }
  if (view.state.phase.type === 'finished') {
    view.status = 'finished'
  }
  view.history.push({ seat, payload, stale: result.status === 'stale' })
  return null
}

/** 招待中か対戦中で、まだ終わっていない */
export function isOngoing (view: GameView): boolean {
  return view.status === 'inviting' || view.status === 'active'
}

/** 対戦中か、参加している人がいる招待。この間は新しいゲームを始められない */
export function isOccupied (view: GameView): boolean {
  return view.status === 'active' || (view.status === 'inviting' && view.accepted.some(Boolean))
}

/**
 * ルームで進行中のゲーム。同時に進行できるのは1つだけ。
 *
 * 同時に始められた場合も全員が同じゲームを選ぶよう、対戦中、参加者のいる招待、誰も参加していない招待の順に
 * 優先し、同じ状態なら ID の小さい方にする。
 */
export function roomGame (views: Iterable<GameView>): GameView | undefined {
  const ongoing = [...views].filter(view => isOngoing(view)).toSorted((a, b) => a.id < b.id ? -1 : 1)
  return ongoing.find(view => view.status === 'active') ?? ongoing.find(view => isOccupied(view)) ?? ongoing[0]
}

/** 今、行動を待たれている席 */
export function waitingSeats (view: GameView): Seat[] {
  const seats = view.players.map((_, seat) => seat)
  if (view.status === 'inviting') {
    return seats.filter(seat => !view.accepted[seat])
  }
  if (view.status !== 'active') {
    return []
  }
  const { phase } = view.state
  switch (phase.type) {
    case 'open': {
      const high = currentOpenBid(view.state)!
      return seats.filter(seat => seat !== high.seat && !phase.passes.some(pass =>
        pass.seat === seat && pass.target.seat === high.seat && pass.target.amount === high.amount))
    }
    case 'sealed': {
      const committing = view.commits.includes(null)
      return seats.filter(seat => committing ? view.commits[seat] === null : phase.amounts[seat] === null)
    }
    case 'finished': {
      return []
    }
    default: {
      return [phase.turn]
    }
  }
}
