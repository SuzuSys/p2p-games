import { z } from 'zod'
import { randomInt, sha256, shuffle } from '@/p2p/crypto'
import { type Entry, sortEntries } from '@/p2p/entry'
import { CARDS } from './cards'
import { type Action, applyAction, createGame, currentOpenBid, type GameState, type Seat } from './engine'

/**
 * 署名付き行動ログから、モダンアートの進行状況を計算する。
 *
 * ゲームは部屋ごとに 1 から番号を付け、前のゲームが終わると次の番号に進む。
 * 各ゲームは、全員が Player か Spectator を選ぶロビーから始まり、start で対戦に移る。
 *
 * 山札の並びは start にそのまま含まれるため、ログを読めば全員の手札が分かる。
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

export const MIN_PLAYERS = 3
export const MAX_PLAYERS = 5

const chooseSchema = z.object({
  type: z.literal('choose'),
  choice: z.enum(['player', 'spectator', 'none']),
  /** 満員のときに、代わりに枠を空ける切断中の人 */
  absent: z.array(z.string()).optional(),
})

const startSchema = z.object({
  type: z.literal('start'),
  players: z.array(z.object({ key: z.string(), name: z.string() })).min(MIN_PLAYERS).max(MAX_PLAYERS),
  startSeat: z.number().int().min(0),
  /** 山札の位置ごとのカード番号 */
  deck: z.array(z.number()).length(CARDS.length),
}).refine(({ players, startSeat, deck }) =>
  startSeat < players.length
  && new Set(players.map(player => player.key)).size === players.length
  && CARDS.every((_, card) => deck.includes(card)))

/** 対戦が始まった後の行動 */
const moveSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('action'), action: actionSchema }),
  /** 入札額のハッシュ。全員分がそろってから reveal で金額を公開する */
  z.object({ type: z.literal('commit'), hash: z.string() }),
  z.object({ type: z.literal('reveal'), amount: z.number(), nonce: z.string() }),
  /** ゲームを中止する。取り消せない */
  z.object({ type: z.literal('cancel') }),
])

const payloadSchema = z.union([chooseSchema, startSchema, moveSchema])

export type Start = z.infer<typeof startSchema>
export type Choice = z.infer<typeof chooseSchema>['choice']
export type Move = z.infer<typeof moveSchema>
export type Payload = z.infer<typeof payloadSchema>

export interface HistoryItem {
  seat: Seat
  payload: Move
  /** 行き違いで無効になった */
  stale: boolean
}

/** 開始前。人は公開鍵で表す */
export interface LobbyView {
  stage: 'lobby'
  id: string
  /** broken: 違反があり続行できない */
  status: 'waiting' | 'broken'
  violation: string | null
  /** 選んだ順 */
  players: string[]
  spectators: string[]
  /** Player を選んだが、満員で認められなかった人 */
  rejected: string[]
}

/** 開始後 */
export interface GameView {
  stage: 'game'
  id: string
  /** 採用された start のハッシュ */
  start: string
  players: Start['players']
  deck: number[]
  /** broken: 違反があり続行できない。canceled: 参加者が中止した */
  status: 'active' | 'finished' | 'broken' | 'canceled'
  violation: string | null
  canceledBy: Seat | null
  state: GameState
  /** 進行中の入札で、各席が出したハッシュ */
  commits: (string | null)[]
  history: HistoryItem[]
  /** Player でない人が書き込んだ行動。ゲームには反映しない */
  outsiders: string[]
}

export type RoomView = LobbyView | GameView

export function createStart (players: Start['players']): Start {
  return {
    type: 'start',
    players: shuffle(players),
    startSeat: randomInt(players.length),
    deck: shuffle(CARDS.map((_, card) => card)),
  }
}

/** 別の人・別の競りのハッシュを使い回せないよう、対象を特定する値も含める */
export function commitmentOf (view: GameView, seat: Seat, amount: number, nonce: string): Promise<string> {
  return sha256(JSON.stringify([view.id, view.start, view.state.revealed.length, seat, amount, nonce]))
}

/** 行動ログからゲームの状況を計算する */
export async function replay (id: string, entries: readonly Entry[]): Promise<RoomView> {
  const { ordered } = sortEntries(entries)
  const chosen = chooseStart(id, ordered)
  return chosen ? play(id, ordered, chosen.entry, chosen.start) : replayLobby(id, ordered)
}

function replayLobby (id: string, ordered: readonly Entry[]): LobbyView {
  const view: LobbyView = {
    stage: 'lobby', id, status: 'waiting', violation: null, players: [], spectators: [], rejected: [],
  }
  const lastHash = new Map<string, string>()
  for (const entry of ordered) {
    const violation = entry.prev === (lastHash.get(entry.author) ?? null)
      ? stepLobby(view, entry)
      : 'conflicting actions by the same person'
    if (violation !== null) {
      view.status = 'broken'
      view.violation = violation
      break
    }
    lastHash.set(entry.author, entry.hash)
  }
  return view
}

/** ロビーを1手進める。違反ならその理由を返す */
function stepLobby (view: LobbyView, { author, payload }: Entry): string | null {
  const parsed = payloadSchema.safeParse(payload)
  if (!parsed.success) {
    return 'unknown action'
  }
  if (parsed.data.type === 'start') {
    return checkStart(view, author, parsed.data)
  }
  if (parsed.data.type !== 'choose') {
    return 'the game has not started'
  }

  const { choice, absent = [] } = parsed.data
  if (choice === 'player' && view.players.includes(author)) {
    return null
  }
  for (const list of [view.players, view.spectators, view.rejected]) {
    const at = list.indexOf(author)
    if (at !== -1) {
      list.splice(at, 1)
    }
  }
  if (choice === 'spectator') {
    view.spectators.push(author)
  } else if (choice === 'player') {
    if (view.players.length >= MAX_PLAYERS) {
      view.players = view.players.filter(key => !absent.includes(key))
    }
    // 同時に選ばれて定員を超えたら、並び順で後の人を認めない
    const list = view.players.length < MAX_PLAYERS ? view.players : view.rejected
    list.push(author)
  }
  return null
}

function checkStart (lobby: LobbyView, author: string, start: Start): string | null {
  if (!start.players.some(player => player.key === author)) {
    return 'started by someone who is not a player'
  }
  return start.players.every(player => lobby.players.includes(player.key))
    ? null
    : 'started with someone who did not choose to play'
}

/**
 * 採用する start を選ぶ。
 *
 * start は、押した人に見えていた行動だけで検証する。後から届いた選択によって、始まったゲームを変えないため。
 * 同時に押されたら、全員が同じ start を選ぶよう、ハッシュの小さい方にする。
 */
function chooseStart (id: string, ordered: readonly Entry[]): { entry: Entry, start: Start } | undefined {
  const byHash = new Map(ordered.map(entry => [entry.hash, entry]))
  const valid: { entry: Entry, start: Start }[] = []
  for (const entry of ordered) {
    const start = startSchema.safeParse(entry.payload)
    if (!start.success) {
      continue
    }
    const seen = ancestorsOf(entry, byHash)
    if (valid.some(other => seen.has(other.entry.hash))) {
      continue
    }
    const lobby = replayLobby(id, sortEntries(ordered.filter(other => seen.has(other.hash))).ordered)
    if (lobby.status === 'waiting' && checkStart(lobby, entry.author, start.data) === null) {
      valid.push({ entry, start: start.data })
    }
  }
  return valid.toSorted((a, b) => a.entry.hash < b.entry.hash ? -1 : 1)[0]
}

/** entry の時点で見えていた行動 */
function ancestorsOf (entry: Entry, byHash: Map<string, Entry>): Set<string> {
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
  return seen
}

async function play (id: string, ordered: readonly Entry[], first: Entry, start: Start): Promise<GameView> {
  const { players, startSeat, deck } = start
  const view: GameView = {
    stage: 'game',
    id,
    start: first.hash,
    players,
    deck,
    status: 'active',
    violation: null,
    canceledBy: null,
    state: createGame(players.length, startSeat),
    commits: players.map(() => null),
    history: [],
    outsiders: [],
  }
  const lastHash = new Map<string, string>()
  /** 採用された start と、それを見たうえでの行動 */
  const informed = new Set([first.hash])

  for (const entry of ordered) {
    const seat = players.findIndex(player => player.key === entry.author)
    const conflicting = entry.prev !== (lastHash.get(entry.author) ?? null)
    lastHash.set(entry.author, entry.hash)
    if ([entry.prev, ...entry.heads].some(hash => hash !== null && informed.has(hash))) {
      informed.add(entry.hash)
    }

    const payload = payloadSchema.safeParse(entry.payload)
    let violation: string | null = null
    if (seat === -1) {
      const isMove = !payload.success || (payload.data.type !== 'choose' && payload.data.type !== 'start')
      if (isMove && informed.has(entry.hash)) {
        view.outsiders.push(entry.hash)
      }
    } else if (conflicting) {
      // 同じ人の行動は必ず一列に並ぶ。分岐していれば、人によって違う行動を見せている
      violation = 'conflicting actions by the same player'
    } else if (!payload.success) {
      violation = 'unknown action'
    } else if (payload.data.type !== 'choose' && payload.data.type !== 'start') {
      if (informed.has(entry.hash) || payload.data.type === 'cancel') {
        violation = await step(view, seat, payload.data)
      } else {
        // 同時に押されて採用されなかった start に対する行動
        view.history.push({ seat, payload: payload.data, stale: true })
      }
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
  }
  return view
}

/** view を1手進める。違反ならその理由を返す */
async function step (view: GameView, seat: Seat, payload: Move): Promise<string | null> {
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

export function isOver (view: RoomView): boolean {
  return view.status !== 'waiting' && view.status !== 'active'
}

export function gameId (number: number): string {
  return `modernArt/${number}`
}

/** gameId の番号。モダンアートのゲームでなければ null */
export function gameNumber (id: string): number | null {
  const match = /^modernArt\/([1-9]\d*)$/.exec(id)
  return match ? Number(match[1]) : null
}

/** ルームで今進行中のゲーム。番号順で最初の、終わっていないもの */
export function roomGame (views: ReadonlyMap<string, RoomView>): RoomView {
  for (let number = 1; ; number++) {
    const id = gameId(number)
    const view = views.get(id)
    if (!view) {
      return replayLobby(id, [])
    }
    if (!isOver(view)) {
      return view
    }
  }
}

/** 今、行動を待たれている席 */
export function waitingSeats (view: GameView): Seat[] {
  const seats = view.players.map((_, seat) => seat)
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
