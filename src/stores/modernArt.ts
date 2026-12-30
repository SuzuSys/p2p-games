import type { Action } from '@/games/modernArt/engine'
import { defineStore } from 'pinia'
import { computed, ref, shallowRef, toRaw, watch } from 'vue'
import {
  type Choice, commitmentOf, createStart, gameNumber, type GameView, isOver, MAX_PLAYERS, MIN_PLAYERS,
  type Payload, replay, roomGame, type RoomView, waitingSeats,
} from '@/games/modernArt/session'
import { type BrowserProfile, openProfile } from '@/p2p/browserStorage'
import { randomToken } from '@/p2p/crypto'
import { GameLog, type LogAlert } from '@/p2p/gameLog'
import { useAppStore } from './app'

const ALERT_TEXTS: Record<LogAlert, string> = {
  deleted: 'Game records were deleted by someone. They are being restored from your copy.',
  invalid: 'Someone wrote invalid data to the game records. It was ignored.',
  unsaved: 'The game could not be saved in this browser. You may not be able to rejoin after a reload.',
}

interface Connection {
  log: GameLog
  profile: BrowserProfile
}

export const useModernArtStore = defineStore('modernArt', () => {
  const app = useAppStore()

  const connection = shallowRef<Connection>()
  const games = shallowRef(new Map<string, RoomView>())
  /** 確認するまでゲームを停止する異常 */
  const alerts = ref<string[]>([])
  const error = ref('')
  const busy = ref(false)
  /** 公開を試みた入札のハッシュ。二重の公開と、失敗時の無限の再試行を防ぐ */
  const revealed = new Set<string>()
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
      return `Waiting for ${undecided.map(person => person.name).join(', ')} to choose.`
    }
    return players.length < MIN_PLAYERS ? `At least ${MIN_PLAYERS} players are needed.` : ''
  })

  const canStart = computed(() =>
    !busy.value && alerts.value.length === 0 && lobby.value?.choice === 'player' && startBlocker.value === '')

  /** 観戦中は -1 */
  const mySeat = computed(() => current.value?.players.findIndex(player => player.key === myKey.value) ?? -1)

  /** 切断中の参加者。戻るまでゲームを停止する */
  const missing = computed(() => {
    const present = new Set(candidates.value.map(player => player.key))
    return current.value?.status === 'active'
      ? current.value.players.filter(player => !present.has(player.key))
      : []
  })

  const canAct = computed(() =>
    !busy.value
    && alerts.value.length === 0
    && missing.value.length === 0
    && !!current.value
    // 入札額の公開は自動で行うので、操作を待たない
    && !(current.value.state.phase.type === 'sealed' && !current.value.commits.includes(null))
    && waitingSeats(current.value).includes(mySeat.value))

  function raise (text: string): void {
    if (alerts.value.includes(text)) {
      return
    }
    alerts.value.push(text)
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
        raise(`Rule violation detected. ${view.violation}`)
      }
      if (view.stage === 'game') {
        notifyGame(view, before?.stage === 'game' ? before : undefined)
      }
    }
    void revealBid()
  }

  function notifyGame (view: GameView, before: GameView | undefined): void {
    if (view.outsiders.length > (before?.outsiders.length ?? 0)) {
      raise('Someone outside the game tried to take an action. It was ignored.')
    }
    if (!before) {
      return
    }
    if (view.start !== before.start && before.history.length > 0) {
      app.snackbars.push({
        text: 'Two players started the game at the same time, so it was dealt again.',
        color: 'warning',
        timeout: -1,
      })
    }
    if (view.canceledBy !== null && !isOver(before)) {
      app.snackbars.push({ text: `${view.players[view.canceledBy]!.name} canceled the game.`, color: 'warning' })
    }
  }

  watch(() => toRaw(app.room), async (room, _, onCleanup) => {
    let active = true
    let opened: Connection | undefined
    onCleanup(() => {
      active = false
      opened?.log.close()
      opened?.profile.release()
      connection.value = undefined
      games.value = new Map()
      alerts.value = []
      error.value = ''
      closed.value = new Set()
    })
    if (!room) {
      return
    }
    let profile: BrowserProfile | undefined
    try {
      profile = await openProfile(room.roomId)
      if (!active) {
        profile.release()
        return
      }
      const log: GameLog = new GameLog(room.yDoc.getArray<unknown>('gameLog/v2'), profile.identity, profile.log, {
        onChange: ids => void refresh(log, ids),
        onAlert: alert => raise(ALERT_TEXTS[alert]),
      })
      opened = { log, profile }
      connection.value = opened
      room.awareness.setLocalStateField('publicKey', profile.identity.publicKey)
    } catch (error_) {
      profile?.release()
      if (active) {
        error.value = messageOf(error_)
      }
    }
  }, { immediate: true })

  function messageOf (error_: unknown): string {
    return error_ instanceof Error ? error_.message : String(error_)
  }

  /** 署名して共有する。ルール違反や行き違いになる行動は、共有する前に取り消す */
  async function send (id: string, payload: Payload): Promise<void> {
    const { log } = connection.value ?? {}
    if (!log || busy.value) {
      return
    }
    busy.value = true
    error.value = ''
    try {
      await log.append(id, payload, async entries => {
        const before = await replay(id, entries.slice(0, -1))
        if (isOver(before)) {
          throw new Error('The game is already over.')
        }
        if (before.stage === 'game' && (payload.type === 'choose' || payload.type === 'start')) {
          throw new Error('The game has already started.')
        }
        const view = await replay(id, entries)
        if (view.status === 'broken') {
          throw new Error(view.violation ?? 'This action is not allowed.')
        }
        if (view.stage === 'game' ? view.history.at(-1)?.stale : view.rejected.includes(myKey.value!)) {
          throw new Error(view.stage === 'game' ? 'The game has just changed. Please try again.' : 'The game is full.')
        }
      })
    } catch (error_) {
      error.value = messageOf(error_)
    } finally {
      busy.value = false
    }
    // 待っている間に全員の入札がそろった場合に備える
    void revealBid()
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

  async function act (action: Exclude<Action, { type: 'sealedBid' }>): Promise<void> {
    if (canAct.value) {
      await send(current.value!.id, { type: 'action', action })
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
      error.value = 'Your bid could not be saved in this browser.'
      return
    }
    await send(view.id, { type: 'commit', hash })
  }

  /** 全員の入札がそろったら、自分の金額を自動で公開する */
  async function revealBid (): Promise<void> {
    const view = current.value
    const { profile } = connection.value ?? {}
    if (!view || !profile || busy.value || alerts.value.length > 0) {
      return
    }
    const { phase } = view.state
    const seat = mySeat.value
    if (seat === -1 || view.status !== 'active' || phase.type !== 'sealed' || view.commits.includes(null) || phase.amounts[seat] !== null) {
      return
    }
    const hash = view.commits[seat]!
    if (revealed.has(hash)) {
      return
    }
    revealed.add(hash)
    const secret = profile.getSecret(hash)
    if (secret === null) {
      error.value = 'Your bid is missing from this browser, so it cannot be revealed.'
      return
    }
    await send(view.id, { type: 'reveal', ...JSON.parse(secret) })
  }

  /** 異常を確認したうえで再開する */
  function dismissAlerts (): void {
    alerts.value = []
    revealed.clear()
    void revealBid()
  }

  /** 終わったゲームの盤面を閉じる。さらに前のゲームが現れないよう、まとめて閉じる */
  function closeEnded (): void {
    for (const view of ended.value) {
      closed.value.add(view.id)
    }
  }

  return {
    connection, active, current, lobby, mySeat, missing, alerts, error, busy, canAct, canPlay, canStart, startBlocker,
    choose, startGame, cancelGame, act, commitBid, dismissAlerts, closeEnded,
  }
})
