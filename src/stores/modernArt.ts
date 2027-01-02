import type { BrowserProfile } from '@/p2p/browserStorage'
import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { findBadStep } from '@/games/modernArt/deck'
import {
  type Choice, commitmentOf, createSecret, createStart, dealtRounds, type GameAction, gameNumber, type GameSecret,
  type GameView, isOver, MAX_PLAYERS, MIN_PLAYERS, openDeal, type OpenedCard, type Payload, pendingSetup,
  prepareSetup, replay, roomGame, type RoomView, waitingSeats,
} from '@/games/modernArt/session'
import { randomToken } from '@/p2p/crypto'
import { GameLog, type LogAlert } from '@/p2p/gameLog'
import { describeViolation, listNames, type MessageKey, t } from '@/plugins/i18n'
import { CodedError } from '@/utils/codedError'
import { describeError } from '@/utils/describeError'
import { useAppStore } from './app'
import { useProfileStore } from './profile'

const ALERT_KEYS: Record<LogAlert, MessageKey> = {
  deleted: 'alert.gameDeleted',
  invalid: 'alert.gameInvalid',
  unsaved: 'alert.gameUnsaved',
}

/** ルール違反になるため、共有する前に取り消した行動 */
class RejectedMove extends Error {
  constructor (readonly view: RoomView) {
    super(view.violation ?? '')
  }
}

function violationOf (view: RoomView): string {
  return view.violation === null
    ? t('error.notAllowed')
    : describeViolation(view.violation, view.stage === 'game' ? view.violator : null)
}

interface Connection {
  log: GameLog
  profile: BrowserProfile
}

export const useModernArtStore = defineStore('modernArt', () => {
  const app = useAppStore()
  const profiles = useProfileStore()

  const connection = shallowRef<Connection>()
  const games = shallowRef(new Map<string, RoomView>())
  /** 確認するまでゲームを停止する異常 */
  const raised = shallowRef<(() => string)[]>([])
  /** 表示するときに訳すので、表示中に言語を切り替えても反映される */
  const alerts = computed(() => raised.value.map(describe => describe()))
  const failure = shallowRef<unknown>()
  const error = computed(() => {
    if (failure.value === undefined) {
      return ''
    }
    return failure.value instanceof RejectedMove ? violationOf(failure.value.view) : describeError(failure.value)
  })
  const busy = ref(false)
  /** 自動で試みた行動。二重の実行と、失敗時の無限の再試行を防ぐ */
  const attempted = new Set<string>()
  /** 自動の行動を1つずつ順番に行うための印 */
  let automating = false
  /** automating の間に、また呼ばれた */
  let automateAgain = false
  /** 自分に配られ、読めたカード。ゲーム(start)ごと、位置ごと */
  const openedCards = shallowRef(new Map<string, Map<number, OpenedCard>>())
  /** 終了後の山札の検証結果。start ごと */
  const verified = ref(new Map<string, 'checking' | 'ok' | 'failed'>())
  /** 自分の画面で閉じたゲーム */
  const closed = ref(new Set<string>())

  const myKey = computed(() => connection.value?.profile.identity.publicKey)

  /** 接続中で、署名の準備ができた人 */
  const candidates = computed(() => {
    const names = new Map<string, string>()
    for (const { user, publicKey } of app.users.values()) {
      if (publicKey) {
        names.set(publicKey, user.username)
      }
    }
    return [...names].map(([key, name]) => ({ key, name }))
  })

  const room = computed(() => roomGame(games.value))

  /** 対戦中のゲーム。自分が参加していないものも含む */
  const active = computed(() => room.value.stage === 'game' ? room.value : undefined)

  const ended = computed(() => [...games.value.values()]
    .filter((view): view is GameView => view.stage === 'game' && isOver(view))
    .toSorted((a, b) => gameNumber(a.id)! - gameNumber(b.id)!))

  /** 盤面を表示するゲーム */
  const current = computed(() => {
    const last = ended.value.at(-1)
    return active.value ?? (last && !closed.value.has(last.id) ? last : undefined)
  })

  /** 開始前のゲームと、接続中の全員の選択 */
  const lobby = computed(() => {
    const view = room.value
    if (!connection.value || view.stage !== 'lobby') {
      return
    }
    const { players, spectators } = view
    const nameOf = new Map(candidates.value.map(({ key, name }) => [key, name]))
    const connected = (keys: string[]) => keys
      .filter(key => nameOf.has(key))
      .map(key => ({ key, name: nameOf.get(key)!, me: key === myKey.value }))
    const undecided = connected([...nameOf.keys()].filter(key => !players.includes(key) && !spectators.includes(key)))
    // 接続した直後などで、まだ署名の準備ができていない人
    for (const [id, { user, publicKey }] of app.users) {
      if (!publicKey) {
        undecided.push({ key: String(id), name: user.username, me: false })
      }
    }
    const mine = (keys: string[]) => keys.includes(myKey.value!)
    return {
      id: view.id,
      players: connected(players),
      spectators: connected(spectators),
      undecided,
      /** Player を選んだまま切断している人 */
      absent: players.filter(key => !nameOf.has(key)),
      full: players.filter(key => nameOf.has(key)).length >= MAX_PLAYERS,
      seats: players.length,
      choice: mine(players) ? 'player' : (mine(spectators) ? 'spectator' : 'none') as Choice,
      rejected: mine(view.rejected),
    }
  })

  const canPlay = computed(() => !busy.value && !!lobby.value && !lobby.value.full)

  /** まだ開始できない理由。開始できるなら空 */
  const startBlocker = computed(() => {
    const { undecided = [], players = [] } = lobby.value ?? {}
    if (undecided.length > 0) {
      return t('lobby.waitingToChoose', { names: listNames(undecided.map(person => person.name)) })
    }
    return players.length < MIN_PLAYERS ? t('lobby.notEnough', { count: MIN_PLAYERS }) : ''
  })

  const canStart = computed(() =>
    !busy.value && alerts.value.length === 0 && lobby.value?.choice === 'player' && startBlocker.value === '')

  /** 観戦中は -1 */
  const mySeat = computed(() => current.value?.players.findIndex(player => player.key === myKey.value) ?? -1)

  /** 切断中の参加者。戻るまでゲームを停止する */
  const missing = computed(() => {
    const present = new Set(candidates.value.map(player => player.key))
    return current.value && !isOver(current.value)
      ? current.value.players.filter(player => !present.has(player.key))
      : []
  })

  /** 自分の手札。まだ読めていないカードは card がない */
  const hand = computed(() => {
    const view = current.value
    if (!view || view.status === 'preparing') {
      return []
    }
    const cards = openedCards.value.get(view.start)
    return (view.state.hands[mySeat.value] ?? []).map(slot => ({ slot, card: cards?.get(slot)?.card }))
  })

  /** 自分の操作を待っている */
  const myTurn = computed(() =>
    alerts.value.length === 0
    && missing.value.length === 0
    && !!current.value
    // 入札額の公開は自動で行うので、操作を待たない
    && !(current.value.state.phase.type === 'sealed' && !current.value.commits.includes(null))
    && current.value.status === 'active'
    && hand.value.every(({ card }) => card !== undefined)
    && waitingSeats(current.value).includes(mySeat.value))

  const canAct = computed(() => !busy.value && myTurn.value)

  function raise (describe: () => string): void {
    const text = describe()
    if (alerts.value.includes(text)) {
      return
    }
    raised.value = [...raised.value, describe]
    console.warn('Game tampering detected:', text)
    app.snackbars.push({ text, color: 'error', timeout: -1 })
  }

  async function refresh (log: GameLog, ids: Iterable<string>): Promise<void> {
    for (const id of ids) {
      if (gameNumber(id) === null) {
        continue
      }
      const entries = log.entriesOf(id)
      const view = await replay(id, entries)
      // 計算中に部屋を出た場合や、より新しい記録で計算し直された場合は捨てる
      if (connection.value?.log !== log || log.entriesOf(id).length !== entries.length) {
        continue
      }
      const before = games.value.get(id)
      games.value = new Map(games.value).set(id, view)
      if (view.status === 'broken' && before?.status !== 'broken') {
        raise(() => t('alert.violation', { reason: violationOf(view) }))
      }
      if (view.stage === 'game') {
        notifyGame(view, before?.stage === 'game' ? before : undefined)
      }
      if (view.stage === 'game' && (before || view.id === current.value?.id)) {
        void verify(view)
      }
    }
    void runAutomatic()
  }

  /** 終了後に全員の秘密がそろったら、山札が正しく作られていたかを検証する */
  async function verify ({ start, status, setup }: GameView): Promise<void> {
    const secrets = setup.secrets.filter(secret => secret !== null)
    if (status !== 'finished' || secrets.length < setup.secrets.length || verified.value.has(start)) {
      return
    }
    const results = verified.value
    results.set(start, 'checking')
    const bad = await findBadStep(setup.decks, secrets)
    results.set(start, bad === null ? 'ok' : 'failed')
    if (bad !== null && results === verified.value) {
      raise(() => t('alert.badDeck'))
    }
  }

  function notifyGame (view: GameView, before: GameView | undefined): void {
    if (view.outsiders.length > (before?.outsiders.length ?? 0)) {
      raise(() => t('alert.outsider'))
    }
    if (!before) {
      return
    }
    if (view.start !== before.start && before.history.length > 0) {
      app.snackbars.push({
        text: t('notice.restarted'),
        color: 'warning',
        timeout: -1,
      })
    }
    if (view.canceledBy !== null && !isOver(before)) {
      app.snackbars.push({ text: t('notice.canceled', { name: view.players[view.canceledBy]!.name }), color: 'warning' })
    }
  }

  watch(() => profiles.session, (session, _, onCleanup) => {
    if (!session) {
      return
    }
    const { room, profile } = session
    let log: GameLog | undefined
    onCleanup(() => {
      log?.close()
      connection.value = undefined
      games.value = new Map()
      raised.value = []
      failure.value = undefined
      closed.value = new Set()
      attempted.clear()
      openedCards.value = new Map()
      verified.value = new Map()
    })
    try {
      const opened: GameLog = new GameLog(room.yDoc.getArray<unknown>('gameLog/v3'), profile.identity, profile.log, {
        onChange: ids => void refresh(opened, ids),
        onAlert: alert => raise(() => t(ALERT_KEYS[alert])),
      })
      log = opened
      connection.value = { log, profile }
      room.awareness.setLocalStateField('publicKey', profile.identity.publicKey)
    } catch (error_) {
      failure.value = error_
    }
  }, { immediate: true, flush: 'sync' })

  /** 署名して共有する。ルール違反や行き違いになる行動は、共有する前に取り消す */
  async function send (id: string, payload: Payload): Promise<void> {
    const { log } = connection.value ?? {}
    if (!log || busy.value) {
      return
    }
    busy.value = true
    failure.value = undefined
    try {
      await log.append(id, payload, async entries => {
        const before = await replay(id, entries.slice(0, -1))
        // 山札の秘密の公開だけは、終了後に行う
        if (isOver(before) && payload.type !== 'disclose') {
          throw new CodedError('error.gameOver')
        }
        if (before.stage === 'game' && (payload.type === 'choose' || payload.type === 'start')) {
          throw new CodedError('error.gameStarted')
        }
        const view = await replay(id, entries)
        // report は、ゲームを止めるために送る
        if (view.status === 'broken' && payload.type !== 'report') {
          throw new RejectedMove(view)
        }
        const added = view.stage === 'game' && before.stage === 'game' && view.history.length > before.history.length
        if (view.stage === 'game' ? added && view.history.at(-1)!.stale : view.rejected.includes(myKey.value!)) {
          throw new CodedError(view.stage === 'game' ? 'error.gameChanged' : 'error.gameFull')
        }
      })
    } catch (error_) {
      failure.value = error_
    } finally {
      busy.value = false
    }
    // 待っている間に、自動で行う行動が必要になった場合に備える
    void runAutomatic()
  }

  /** Player か Spectator を選ぶ。none で未選択に戻す */
  async function choose (choice: Choice): Promise<void> {
    if (!lobby.value) {
      return
    }
    const { id, absent, seats } = lobby.value
    // 満員なら、切断中の人と入れ替わる
    const replacing = choice === 'player' && seats >= MAX_PLAYERS
    await send(id, { type: 'choose', choice, ...replacing && { absent } })
  }

  async function startGame (): Promise<void> {
    if (canStart.value) {
      const { id, players } = lobby.value!
      await send(id, createStart(players.map(({ key, name }) => ({ key, name }))))
    }
  }

  /** 進められなくなったときのために、切断中の人や警告があっても中止できる */
  function cancelGame (id: string): Promise<void> {
    return send(id, { type: 'cancel' })
  }

  async function act (action: GameAction): Promise<void> {
    if (canAct.value) {
      await send(current.value!.id, { type: 'action', action })
    }
  }

  /** 手札からカードを出す。本物であることを示すため、全員分の鍵も公開する */
  async function playCard (type: 'play' | 'addSecond', slot: number): Promise<void> {
    const cards = current.value && openedCards.value.get(current.value.start)
    const found = cards?.get(slot)
    if (found) {
      await act({ type, slot, card: found.card, keys: found.keys })
    }
  }

  /** 入札額のハッシュだけを共有する。金額は公開するときまでこのブラウザに保存する */
  async function commitBid (amount: number): Promise<void> {
    const view = current.value
    const { profile } = connection.value ?? {}
    if (!canAct.value || !view || !profile) {
      return
    }
    const nonce = randomToken()
    const hash = await commitmentOf(view, mySeat.value, amount, nonce)
    try {
      profile.setSecret(hash, JSON.stringify({ amount, nonce }))
    } catch {
      failure.value = new CodedError('error.bidUnsaved')
      return
    }
    await send(view.id, { type: 'commit', hash })
  }

  /** 準備・配札・入札の公開・検証のうち、今必要なものを自動で行う */
  async function runAutomatic (): Promise<void> {
    automateAgain = true
    if (automating) {
      return
    }
    automating = true
    try {
      // 1つ進むと次の行動が必要になることがあるので、なくなるまで続ける
      while (automateAgain) {
        automateAgain = false
        if (await automate()) {
          automateAgain = true
        }
      }
    } catch (error_) {
      failure.value = error_
    } finally {
      automating = false
    }
  }

  /** 自動の行動を1つ行う。行うものがなければ false */
  async function automate (): Promise<boolean> {
    const target = connection.value
    if (!target || busy.value || alerts.value.length > 0) {
      return false
    }
    // 終わったゲームでも、山札の秘密の公開が残っていることがある
    const views = [...ended.value, ...active.value ? [active.value] : []]
    for (const view of views) {
      const seat = view.players.findIndex(player => player.key === myKey.value)
      if (seat === -1) {
        continue
      }
      const pending = pendingSetup(view, seat)
      if (pending !== null && attempt(view, pending)) {
        const step = await prepareSetup(view, seat, await secretOf(target.profile, view, pending === 'envelope'))
        if (connection.value === target) {
          await send(view.id, step)
        }
        return true
      }
      if (!isOver(view) && (await openCards(target, view, seat) || await revealBid(target.profile, view, seat))) {
        return true
      }
    }
    return false
  }

  /** 初めて試みるなら true */
  function attempt (view: GameView, name: string): boolean {
    const key = `${view.start}/${name}`
    if (attempted.has(key)) {
      return false
    }
    attempted.add(key)
    return true
  }

  async function secretOf (profile: BrowserProfile, view: GameView, create: boolean): Promise<GameSecret> {
    const name = `game/${view.start}`
    const saved = profile.getSecret(name)
    if (saved !== null) {
      return JSON.parse(saved)
    }
    if (!create) {
      throw new CodedError('error.deckKeysMissing')
    }
    const secret = await createSecret()
    profile.setSecret(name, JSON.stringify(secret))
    return secret
  }

  /** 新しく配られたカードを読む */
  async function openCards (target: Connection, view: GameView, seat: number): Promise<boolean> {
    const round = dealtRounds(view).find(number => attempt(view, `open/${number}`))
    if (round === undefined) {
      return false
    }
    const cards = await openDeal(view, seat, round, await secretOf(target.profile, view, false))
    if (connection.value !== target) {
      return true
    }
    if (cards) {
      const known = openedCards.value.get(view.start) ?? []
      openedCards.value = new Map(openedCards.value).set(view.start, new Map([...known, ...cards]))
    } else {
      await send(view.id, { type: 'report' })
    }
    return true
  }

  /** 全員の入札がそろったら、自分の金額を自動で公開する */
  async function revealBid (profile: BrowserProfile, view: GameView, seat: number): Promise<boolean> {
    const { phase } = view.state
    if (view.status !== 'active' || phase.type !== 'sealed' || view.commits.includes(null) || phase.amounts[seat] !== null) {
      return false
    }
    const hash = view.commits[seat]!
    if (!attempt(view, hash)) {
      return false
    }
    const secret = profile.getSecret(hash)
    if (secret === null) {
      throw new CodedError('error.bidMissing')
    }
    await send(view.id, { type: 'reveal', ...JSON.parse(secret) })
    return true
  }

  /** 異常を確認したうえで再開する */
  function dismissAlerts (): void {
    raised.value = []
    attempted.clear()
    void runAutomatic()
  }

  /** 終わったゲームの盤面を閉じる。さらに前のゲームが現れないよう、まとめて閉じる */
  function closeEnded (): void {
    for (const view of ended.value) {
      closed.value.add(view.id)
    }
  }

  return {
    connection, active, current, lobby, mySeat, missing, alerts, error, busy, myTurn, canAct, canPlay, canStart, startBlocker, hand, verified,
    choose, startGame, cancelGame, act, playCard, commitBid, dismissAlerts, closeEnded,
  }
})
