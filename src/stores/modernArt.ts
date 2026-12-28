import type { Action } from '@/games/modernArt/engine'
import { defineStore } from 'pinia'
import { computed, ref, shallowRef, toRaw, watch } from 'vue'
import { commitmentOf, createStart, type GameView, type Payload, replay, waitingSeats } from '@/games/modernArt/session'
import { type BrowserProfile, openProfile } from '@/p2p/browserStorage'
import { randomToken } from '@/p2p/crypto'
import { GameLog, type LogAlert } from '@/p2p/gameLog'
import { useAppStore } from './app'

export const MIN_PLAYERS = 3
export const MAX_PLAYERS = 5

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
  const games = shallowRef(new Map<string, GameView>())
  /** 確認するまでゲームを停止する異常 */
  const alerts = ref<string[]>([])
  const error = ref('')
  const busy = ref(false)
  /** 公開を試みた入札のハッシュ。二重の公開と、失敗時の無限の再試行を防ぐ */
  const revealed = new Set<string>()
  /** 自分の画面で閉じたゲーム */
  const closed = ref(new Set<string>())

  const myKey = computed(() => connection.value?.profile.identity.publicKey)

  /** 接続中で、ゲームに参加できる人 */
  const candidates = computed(() => {
    const names = new Map<string, string>()
    for (const { user, publicKey } of app.users.values()) {
      if (publicKey) {
        names.set(publicKey, user.username)
      }
    }
    return [...names].map(([key, name]) => ({ key, name }))
  })

  const myGames = computed(() => [...games.value.values()].filter(view => view.players.some(player => player.key === myKey.value)))

  const current = computed(() => {
    const open = myGames.value.filter(view => !closed.value.has(view.id) && view.status !== 'inviting')
    // 複数あっても、参加者全員が同じゲームを表示するように ID で選ぶ
    const active = open.filter(view => view.status === 'active').toSorted((a, b) => a.id < b.id ? -1 : 1)
    return active[0] ?? open.at(-1)
  })
  const invitations = computed(() => myGames.value.filter(view => view.status === 'inviting' && !closed.value.has(view.id)))
  const resumable = computed(() => myGames.value.filter(view => view.status === 'active' && view.id !== current.value?.id))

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
      const entries = log.entriesOf(id)
      const view = await replay(id, entries)
      // 計算中に部屋を出た場合や、より新しい記録で計算し直された場合は捨てる
      if (connection.value?.log !== log || log.entriesOf(id).length !== entries.length) {
        continue
      }
      if (!view) {
        // 最初の行動が届いているのに読めないなら、不正な形式で始められている
        if (entries.some(entry => entry.hash === id)) {
          raise(ALERT_TEXTS.invalid)
        }
        continue
      }
      const before = games.value.get(id)
      games.value = new Map(games.value).set(id, view)
      if (view.outsiders.length > (before?.outsiders.length ?? 0)) {
        raise('Someone outside the game tried to take an action. It was ignored.')
      }
      if (view.status === 'broken' && before?.status !== 'broken') {
        raise(`Rule violation detected. ${view.violation}`)
      }
    }
    void revealBid()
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
      const log: GameLog = new GameLog(room.yDoc.getArray<unknown>('gameLog'), profile.identity, profile.log, {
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
  async function send (id: string | null, payload: unknown): Promise<void> {
    const { log } = connection.value ?? {}
    if (!log || busy.value) {
      return
    }
    busy.value = true
    error.value = ''
    try {
      await log.append(id, payload, async entries => {
        const view = await replay(id ?? entries[0]!.hash, entries)
        if (!view || view.status === 'broken') {
          throw new Error(view?.violation ?? 'The game could not be started.')
        }
        if (id !== null && view.history.at(-1)?.stale) {
          throw new Error('The bid has just changed. Please try again.')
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

  function startGame (): Promise<void> {
    return send(null, createStart(candidates.value))
  }

  function accept (id: string): Promise<void> {
    const payload: Payload = { type: 'accept' }
    return send(id, payload)
  }

  async function act (action: Action): Promise<void> {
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
    if (view.status !== 'active' || phase.type !== 'sealed' || view.commits.includes(null) || phase.amounts[seat] !== null) {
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

  function closeGame (id: string): void {
    closed.value.add(id)
  }

  function reopenGame (id: string): void {
    closed.value.delete(id)
    // 進行中のゲームは1つだけ表示するので、他は閉じる
    for (const view of resumable.value) {
      if (view.id !== id) {
        closed.value.add(view.id)
      }
    }
  }

  return {
    connection, current, invitations, resumable, candidates, myKey, mySeat, missing, alerts, error, busy, canAct,
    startGame, accept, act, commitBid, dismissAlerts, closeGame, reopenGame,
  }
})
