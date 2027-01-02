import type { Reason } from './reasons'
import { z } from 'zod'
import { pause } from '@/p2p/commutative'
import { randomToken, seededShuffle, sha256 } from '@/p2p/crypto'
import { type Entry, sortEntries } from '@/p2p/entry'
import { generateBoxKey, openBox, sealBox } from '@/p2p/sealedBox'
import { DEALS } from './cards'
import { cardValues, checkCard, openCard, parseDeck, rekeyDeck, shuffleDeck, slotKey } from './deck'
import { type Action, applyAction, createGame, currentOpenBid, type GameState, type Seat } from './engine'

/**
 * 署名付き行動ログから、モダンアートの進行状況を計算する。
 *
 * ゲームは部屋ごとに 1 から番号を付け、前のゲームが終わると次の番号に進む。
 * 各ゲームは、全員が Player か Spectator を選ぶロビーから始まり、start で対戦に移る。
 *
 * start の後は、次の準備を自動で行ってから対戦に入る。
 *
 * 1. envelope: 全員が、秘密の数のハッシュを出す(封筒)
 * 2. open: 全員分がそろったら数を公開する。全員の数から席順を決め、席 0 が最初の手番になる
 * 3. shuffle, rekey: 席順に1人ずつ、山札を混ぜて暗号化する(deck.ts)
 * 4. deal: 配られるカードの鍵を、受取人だけが読める形で送る。ラウンドごとに行う
 *
 * 終了後は disclose で山札の秘密を公開し、手順を検証する。
 */

const bidSchema = z.object({ seat: z.number(), amount: z.number() })

const actionSchema = z.discriminatedUnion('type', [
  /** keys は、そのカードの全員分の鍵(席順)。出したカードが本物であることを示す */
  z.object({ type: z.literal('play'), slot: z.number(), card: z.number(), keys: z.array(z.string()) }),
  z.object({ type: z.literal('addSecond'), slot: z.number(), card: z.number(), keys: z.array(z.string()) }),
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
}).refine(({ players }) => new Set(players.map(player => player.key)).size === players.length)

/** 自動で行う、準備と検証のための行動 */
const setupSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('envelope'),
    hash: z.string(),
    /** 自分宛ての鍵を暗号化してもらうための公開鍵 */
    boxKey: z.string().regex(/^[\w-]{43}\.[\w-]{43}$/),
  }),
  z.object({ type: z.literal('open'), number: z.string() }),
  z.object({ type: z.literal('shuffle'), deck: z.string() }),
  z.object({ type: z.literal('rekey'), deck: z.string() }),
  /** boxes は受取人の席順。自分の席は null */
  z.object({ type: z.literal('deal'), round: z.number(), boxes: z.array(z.string().nullable()) }),
  /** 配られたカードを開けなかった */
  z.object({ type: z.literal('report') }),
  z.object({ type: z.literal('disclose'), secret: z.string() }),
])

/** 対戦が始まった後の行動 */
const moveSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('action'), action: actionSchema }),
  /** 入札額のハッシュ。全員分がそろってから reveal で金額を公開する */
  z.object({ type: z.literal('commit'), hash: z.string() }),
  z.object({ type: z.literal('reveal'), amount: z.number(), nonce: z.string() }),
  /** ゲームを中止する。取り消せない */
  z.object({ type: z.literal('cancel') }),
])

const payloadSchema = z.union([chooseSchema, startSchema, setupSchema, moveSchema])

export type Start = z.infer<typeof startSchema>
export type Choice = z.infer<typeof chooseSchema>['choice']
export type SetupStep = z.infer<typeof setupSchema>
export type Move = z.infer<typeof moveSchema>
export type GameAction = z.infer<typeof actionSchema>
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
  violation: Reason | null
  /** 選んだ順 */
  players: string[]
  spectators: string[]
  /** Player を選んだが、満員で認められなかった人 */
  rejected: string[]
}

/** 席ごとの配列は、抽選が終わると席順に並べ替わる */
export interface Setup {
  envelopes: (string | null)[]
  boxKeys: (string | null)[]
  numbers: (string | null)[]
  /** 全員の shuffle の結果、全員の rekey の結果の順 */
  decks: string[]
  /** 完成した山札の、位置ごとの暗号。完成するまでは空 */
  locked: readonly bigint[]
  /** ラウンド・送り手・受取人ごとの、暗号化した鍵 */
  deals: (string | null)[][][]
  /** 終了後に公開された、山札の秘密 */
  secrets: (string | null)[]
}

/** 開始後 */
export interface GameView {
  stage: 'game'
  id: string
  /** 採用された start のハッシュ */
  start: string
  /** 抽選が終わると席順に並ぶ */
  players: Start['players']
  setup: Setup
  /** preparing: 抽選・シャッフル・最初の配札の途中。broken: 違反があり続行できない。canceled: 参加者が中止した */
  status: 'preparing' | 'active' | 'finished' | 'broken' | 'canceled'
  violation: Reason | null
  /** 違反と判定された行動をした人の名前 */
  violator: string | null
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
  return { type: 'start', players }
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
function stepLobby (view: LobbyView, { author, payload }: Entry): Reason | null {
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

function checkStart (lobby: LobbyView, author: string, start: Start): Reason | null {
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
  const { players } = start
  const view: GameView = {
    stage: 'game',
    id,
    start: first.hash,
    players,
    setup: {
      envelopes: players.map(() => null),
      boxKeys: players.map(() => null),
      numbers: players.map(() => null),
      decks: [],
      locked: [],
      deals: [],
      secrets: players.map(() => null),
    },
    status: 'preparing',
    violation: null,
    violator: null,
    canceledBy: null,
    state: createGame(players.length),
    commits: players.map(() => null),
    history: [],
    outsiders: [],
  }
  const lastHash = new Map<string, string>()
  /** 採用された start と、それを見たうえでの行動 */
  const informed = new Set([first.hash])

  for (const entry of ordered) {
    // 席順は抽選で変わるので、毎回探す
    const seat = view.players.findIndex(player => player.key === entry.author)
    const conflicting = entry.prev !== (lastHash.get(entry.author) ?? null)
    lastHash.set(entry.author, entry.hash)
    if ([entry.prev, ...entry.heads].some(hash => hash !== null && informed.has(hash))) {
      informed.add(entry.hash)
    }

    const payload = payloadSchema.safeParse(entry.payload)
    let violation: Reason | null = null
    if (seat === -1) {
      const relevant = !payload.success || (payload.data.type !== 'choose' && payload.data.type !== 'start')
      if (relevant && informed.has(entry.hash)) {
        view.outsiders.push(entry.hash)
      }
    } else if (conflicting) {
      // 同じ人の行動は必ず一列に並ぶ。分岐していれば、人によって違う行動を見せている
      violation = 'conflicting actions by the same player'
    } else if (!payload.success) {
      violation = 'unknown action'
    } else if (payload.data.type !== 'choose' && payload.data.type !== 'start' && (informed.has(entry.hash) || payload.data.type === 'cancel')) {
      violation = isMove(payload.data)
        ? await stepMove(view, seat, payload.data)
        : await stepSetup(view, seat, payload.data)

      // それ以外は、同時に押されて採用されなかった start に対する行動なので無視する
    }

    if (violation !== null) {
      view.status = 'broken'
      view.violation = violation
      view.violator = view.players[seat]!.name
      break
    }
    if (view.canceledBy !== null) {
      // 中止と行き違いになった行動を違反にしないよう、これより後は読まない
      break
    }
  }
  return view
}

function isMove (payload: Payload): payload is Move {
  return moveSchema.options.some(option => option.shape.type.value === payload.type)
}

function isComplete<T> (list: readonly (T | null)[]): list is T[] {
  return !list.includes(null)
}

function envelopeOf (view: GameView, key: string, number: string): Promise<string> {
  return sha256(JSON.stringify([view.id, view.start, key, number]))
}

/** そのラウンドの始めに、席ごとに配られる山札の位置。engine.ts の配り方に合わせる */
export function dealtSlots (players: number, round: number, seat: Seat): number[] {
  const counts = DEALS[players]!
  const start = counts.slice(0, round - 1).reduce((sum, count) => sum + count, 0) * players
  const count = counts[round - 1]!
  return Array.from({ length: count }, (_, i) => start + seat * count + i)
}

/** 今のラウンドのカードの鍵を、まだ送っていない席 */
function undealtSeats (view: GameView): Seat[] {
  const { round } = view.state
  if (dealtSlots(view.players.length, round, 0).length === 0) {
    return []
  }
  return view.players.flatMap((_, seat) => view.setup.deals[round - 1]?.[seat] ? [] : [seat])
}

/** 新しいラウンドのカードを配っている途中か */
export function isDealing (view: GameView): boolean {
  return undealtSeats(view).length > 0
}

/** 準備か検証を1つ進める。違反ならその理由を返す */
async function stepSetup (view: GameView, seat: Seat, payload: SetupStep): Promise<Reason | null> {
  const { setup, players } = view
  if (payload.type === 'disclose') {
    if (view.status !== 'finished') {
      return 'disclosed the deck secret too early'
    }
    if (setup.secrets[seat] !== null) {
      return 'already disclosed the deck secret'
    }
    setup.secrets[seat] = payload.secret
    return null
  }
  if (view.status === 'finished') {
    return 'the game is over'
  }

  switch (payload.type) {
    case 'envelope': {
      if (setup.envelopes[seat] !== null) {
        return 'already submitted an envelope'
      }
      setup.envelopes[seat] = payload.hash
      setup.boxKeys[seat] = payload.boxKey
      return null
    }
    case 'open': {
      if (!isComplete(setup.envelopes)) {
        return 'opened the envelope too early'
      }
      if (setup.numbers[seat] !== null) {
        return 'already opened the envelope'
      }
      if (setup.envelopes[seat] !== await envelopeOf(view, players[seat]!.key, payload.number)) {
        return 'the opened number does not match the envelope'
      }
      setup.numbers[seat] = payload.number
      if (isComplete(setup.numbers)) {
        const order = await seededShuffle(players.map((_, i) => i), JSON.stringify([view.id, view.start, setup.numbers]))
        const arrange = <T>(list: readonly T[]) => order.map(i => list[i]!)
        view.players = arrange(players)
        setup.envelopes = arrange(setup.envelopes)
        setup.boxKeys = arrange(setup.boxKeys)
        setup.numbers = arrange(setup.numbers)
      }
      return null
    }
    case 'shuffle':
    case 'rekey': {
      const step = setup.decks.length
      const expected = step < players.length ? 'shuffle' : 'rekey'
      if (!isComplete(setup.numbers) || step >= players.length * 2 || payload.type !== expected || seat !== step % players.length) {
        return 'shuffled the deck out of turn'
      }
      const deck = parseDeck(payload.deck)
      if (!deck) {
        return 'the shuffled deck is invalid'
      }
      setup.decks.push(payload.deck)
      if (setup.decks.length === players.length * 2) {
        setup.locked = deck
      }
      return null
    }
    case 'deal': {
      const { round, boxes } = payload
      if (setup.locked.length === 0 || round !== view.state.round || !undealtSeats(view).includes(seat)) {
        return 'dealt cards at the wrong time'
      }
      if (boxes.length !== players.length || boxes.some((box, to) => (box === null) !== (to === seat))) {
        return 'dealt cards to the wrong players'
      }
      setup.deals[round - 1] ??= []
      setup.deals[round - 1]![seat] = boxes
      if (view.status === 'preparing' && undealtSeats(view).length === 0) {
        view.status = 'active'
      }
      return null
    }
    case 'report': {
      return 'could not open a dealt card, so the deck or the keys are wrong'
    }
  }
}

/** 対戦を1手進める。違反ならその理由を返す */
async function stepMove (view: GameView, seat: Seat, payload: Move): Promise<Reason | null> {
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
  if (view.status === 'preparing' || isDealing(view)) {
    return 'the cards have not been dealt yet'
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
      if (action.type === 'play' || action.type === 'addSecond') {
        const { slot, card, keys } = payload.action as Extract<GameAction, { type: 'play' }>
        const locked = view.setup.locked[slot]
        if (locked === undefined || keys.length !== view.players.length || !await checkCard(locked, card, keys)) {
          return 'card does not match the deck'
        }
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
  return !['waiting', 'preparing', 'active'].includes(view.status)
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
  if (view.status === 'preparing') {
    const { envelopes, numbers, decks } = view.setup
    if (!isComplete(envelopes)) {
      return seats.filter(seat => envelopes[seat] === null)
    }
    if (!isComplete(numbers)) {
      return seats.filter(seat => numbers[seat] === null)
    }
    return decks.length < seats.length * 2 ? [decks.length % seats.length] : undealtSeats(view)
  }
  if (view.status !== 'active') {
    return []
  }
  const undealt = undealtSeats(view)
  if (undealt.length > 0) {
    return undealt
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

/** ゲームごとの、自分だけが知る値。最初の封筒を出す前に保存する */
export interface GameSecret {
  number: string
  deck: string
  boxPrivateKey: string
  boxPublicKey: string
}

export async function createSecret (): Promise<GameSecret> {
  const { publicKey, privateKey } = await generateBoxKey()
  return { number: randomToken(), deck: randomToken(), boxPrivateKey: privateKey, boxPublicKey: publicKey }
}

/** 今、自分のブラウザが自動で行うべき準備や検証。同じ名前の作業は、1つのゲームで1回だけ行う */
export function pendingSetup (view: GameView, seat: Seat): string | null {
  if (seat === -1) {
    return null
  }
  const { setup, players } = view
  if (view.status === 'finished') {
    return setup.secrets[seat] === null ? 'disclose' : null
  }
  if (isOver(view) || !waitingSeats(view).includes(seat)) {
    return null
  }
  if (view.status === 'preparing') {
    if (setup.envelopes[seat] === null) {
      return 'envelope'
    }
    if (!isComplete(setup.numbers)) {
      return 'open'
    }
    if (setup.decks.length < players.length * 2) {
      return setup.decks.length < players.length ? 'shuffle' : 'rekey'
    }
  }
  return undealtSeats(view).includes(seat) ? `deal/${view.state.round}` : null
}

/** 誰から誰への、何の箱か */
function boxContext (view: GameView, round: number, from: Seat, to: Seat): string {
  return JSON.stringify([view.id, view.start, round, view.players[from]!.key, view.players[to]!.key])
}

/** pendingSetup の作業の内容を作る */
export async function prepareSetup (view: GameView, seat: Seat, secret: GameSecret): Promise<SetupStep> {
  const { setup, players, state: { round } } = view
  const pending = pendingSetup(view, seat)
  switch (pending) {
    case 'envelope': {
      return {
        type: 'envelope',
        hash: await envelopeOf(view, players[seat]!.key, secret.number),
        boxKey: secret.boxPublicKey,
      }
    }
    case 'open': {
      return { type: 'open', number: secret.number }
    }
    case 'shuffle':
    case 'rekey': {
      const last = setup.decks.at(-1)
      const deck = last === undefined ? await cardValues() : parseDeck(last)!
      return { type: pending, deck: await (pending === 'shuffle' ? shuffleDeck : rekeyDeck)(deck, secret.deck) }
    }
    case 'disclose': {
      return { type: 'disclose', secret: secret.deck }
    }
    case null: {
      throw new Error('Nothing to prepare.')
    }
    default: {
      const boxes = await Promise.all(players.map(async (_, to) => {
        if (to === seat) {
          return null
        }
        const keys = await Promise.all(dealtSlots(players.length, round, to).map(slot => slotKey(secret.deck, slot)))
        return sealBox(JSON.stringify(keys), secret.boxPrivateKey, setup.boxKeys[to]!, boxContext(view, round, seat, to))
      }))
      return { type: 'deal', round, boxes }
    }
  }
}

export interface OpenedCard {
  card: number
  /** 出すときに公開する、全員分の鍵 */
  keys: string[]
}

/** そのラウンドに自分へ配られた全カードを、位置ごとに読む。1枚でも読めなければ null */
export async function openDeal (
  view: GameView, seat: Seat, round: number, secret: GameSecret,
): Promise<Map<number, OpenedCard> | null> {
  const { setup, players } = view
  const slots = dealtSlots(players.length, round, seat)
  const keysBySeat = await Promise.all(players.map(async (_, from) => {
    if (from === seat) {
      return Promise.all(slots.map(slot => slotKey(secret.deck, slot)))
    }
    const text = await openBox(
      setup.deals[round - 1]![from]![seat]!, secret.boxPrivateKey, setup.boxKeys[from]!, boxContext(view, round, from, seat),
    )
    try {
      return z.array(z.string()).length(slots.length).parse(JSON.parse(text ?? ''))
    } catch {
      return null
    }
  }))
  if (!isComplete(keysBySeat)) {
    return null
  }
  const opened = new Map<number, OpenedCard>()
  for (const [i, slot] of slots.entries()) {
    const keys = keysBySeat.map(list => list[i]!)
    const card = await openCard(setup.locked[slot]!, keys)
    if (card === null) {
      return null
    }
    opened.set(slot, { card, keys })
    await pause()
  }
  return opened
}

/** 全員分の鍵が届いているラウンド */
export function dealtRounds (view: GameView): number[] {
  return view.setup.deals.flatMap((deal, i) =>
    view.players.every((_, seat) => deal[seat]) ? [i + 1] : [])
}
