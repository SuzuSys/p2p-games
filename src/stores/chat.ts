import { defineStore } from 'pinia'
import { computed, shallowRef, watch } from 'vue'
import { CHAT_ID, type ChatPayload, chatPayloadSchema, readChat } from '@/chat/messages'
import { GameLog, type LogAlert } from '@/p2p/gameLog'
import { type MessageKey, t } from '@/plugins/i18n'
import { CodedError } from '@/utils/codedError'
import { useAppStore } from './app'
import { useProfileStore } from './profile'

const ALERT_KEYS: Record<LogAlert, MessageKey> = {
  deleted: 'alert.chatDeleted',
  invalid: 'alert.chatInvalid',
  unsaved: 'alert.chatUnsaved',
}

/** 同じ警告を続けて出さない時間(ミリ秒) */
const ALERT_INTERVAL = 30_000

/** 署名付きのチャット。異常があっても知らせるだけで、ゲームは止めない */
export const useChatStore = defineStore('chat', () => {
  const app = useAppStore()
  const profiles = useProfileStore()

  const connection = shallowRef<{ log: GameLog, publicKey: string }>()
  const view = shallowRef(readChat([]))
  const alertedAt = new Map<LogAlert, number>()

  const ready = computed(() => !!connection.value)

  function raise (alert: LogAlert): void {
    const now = Date.now()
    if (now - (alertedAt.get(alert) ?? -Infinity) < ALERT_INTERVAL) {
      return
    }
    alertedAt.set(alert, now)
    console.warn('Chat tampering detected:', alert)
    app.snackbars.push({ text: t(ALERT_KEYS[alert]), color: 'error', timeout: -1 })
  }

  watch(() => profiles.session, (session, _, onCleanup) => {
    if (!session) {
      return
    }
    const { room, profile: { identity } } = session
    // 保存容量をゲームと共有しているため、チャットは保存しない。部屋に残っている人から受け取る
    const storage = { load: () => [], save: () => {} }
    const log: GameLog = new GameLog(room.yDoc.getArray<unknown>('chatLog/v1'), identity, storage, {
      onChange: () => {
        const { malformed } = view.value
        view.value = readChat(log.entriesOf(CHAT_ID))
        if (view.value.malformed > malformed) {
          raise('invalid')
        }
      },
      onAlert: raise,
    })
    connection.value = { log, publicKey: identity.publicKey }
    onCleanup(() => {
      log.close()
      connection.value = undefined
      view.value = readChat([])
      alertedAt.clear()
    })
  }, { immediate: true, flush: 'sync' })

  async function append (payload: ChatPayload): Promise<void> {
    if (!connection.value) {
      throw new CodedError('error.disconnected')
    }
    await connection.value.log.append(CHAT_ID, chatPayloadSchema.parse(payload), async () => {})
  }

  function send (message: string): Promise<void> {
    return append({ type: 'message', name: app.username, message })
  }

  // 発言した後に名前を変えたら、これまでの発言にも反映する
  const renamed = computed(() => {
    const known = connection.value && view.value.names.get(connection.value.publicKey)
    return known !== undefined && known !== app.username ? app.username : null
  })
  watch(renamed, async name => {
    if (name !== null) {
      try {
        await append({ type: 'rename', name })
      } catch (error) {
        console.warn('Could not share the new name:', error)
      }
    }
  })

  return { ready, view, send }
})
