import type { ColorType } from '@/plugins/vuetify'
import type { Awareness } from 'y-protocols/awareness'
import type { Doc } from 'yjs'
import { getYjsDoc, getYjsValue, syncedStore } from '@syncedstore/core'
// Utilities
import { defineStore } from 'pinia'
import Peer from 'simple-peer/simplepeer.min.js'
import { ref, type Ref } from 'vue'
import { WebrtcProvider } from 'y-webrtc'
import { Array as yArray } from 'yjs'
import { z } from 'zod'
import { installChunking } from '@/p2p/chunking'
import { describeChatViolation, detectChatViolations } from '@/utils/chatGuard'

// 接続を作る前に、大きなログを送れるようにする
installChunking(Peer)

const chatSchema = z.object({
  from: z.number(),
  message: z.string(),
})

interface RoomStore {
  roomId: string
  password: string
  store: ReturnType<typeof syncedStore<{
    chats: z.infer<typeof chatSchema>[]
  }>>
  yDoc: Doc
  provider: WebrtcProvider
  awareness: Awareness
}

interface Snackbar {
  text: string
  color: ColorType
  timeout?: number
}

const awarenessLocalStateSchema = z.object({
  username: z.string(),
})

const awarenessStatusSchema = z.map(
  z.number(),
  z.object({
    user: awarenessLocalStateSchema,
    /** ゲームの行動に署名する鍵。準備ができるまでは存在しない */
    publicKey: z.string().optional(),
  }),
)

export const tabs = {
  home: 'Home',
  chat: 'Chat',
  game: 'Game',
} as const

export const useAppStore = defineStore('app', () => {
  const tab: Ref<(keyof typeof tabs)[number]> = ref('Home')
  const username = ref('')
  const room: Ref<RoomStore | undefined> = ref()
  const snackbars: Ref<Snackbar[]> = ref([])
  const users: Ref<z.infer<typeof awarenessStatusSchema>> = ref(new Map())

  const createRoom = (roomId: string, password: string) => {
    const store = syncedStore({
      chats: [] as z.infer<typeof chatSchema>[],
    })
    const yDoc = getYjsDoc(store)

    const yChats = getYjsValue(store.chats)

    yDoc.on('afterTransaction', tr => {
      console.log(tr.changed)
    })

    const provider = new WebrtcProvider(roomId, yDoc, {
      password,
      signaling: [import.meta.env.VITE_SIGNALING],
    })

    provider.on('synced', _ => snackbars.value.push({
      text: 'Synced!',
      color: 'success',
    }))

    provider.on('peers', arg => {
      console.log(arg)
    })

    if (yChats instanceof yArray) {
      yChats.observeDeep(events => {
        const violations = detectChatViolations(yChats, events)
        if (violations.length === 0) {
          return
        }

        console.warn('Chat tampering detected', violations)
        snackbars.value.push({
          text: `Chat tampering detected: ${violations.map(v => describeChatViolation(v)).join(', ')}`,
          color: 'error',
          timeout: -1, // 見逃さないよう、閉じるまで表示する
        })
      })
    }

    const awareness = provider.awareness

    awareness.setLocalStateField('user', {
      username: username.value,
    } as z.infer<typeof awarenessLocalStateSchema>)

    users.value = awarenessStatusSchema.parse(awareness.getStates())

    awareness.on('change', () => {
      users.value = awarenessStatusSchema.parse(awareness.getStates())
    })

    room.value = {
      roomId, password, store, yDoc, provider, awareness,
    }
  }

  const changeUsername = (name: string) => {
    username.value = name
    room.value?.awareness.setLocalStateField('user', {
      username: name,
    } as z.infer<typeof awarenessLocalStateSchema>)
  }

  const sendMessage = (msg: string) => {
    if (room.value) {
      const clientId = room.value.yDoc.clientID
      room.value.store.chats.push({
        from: clientId,
        message: msg,
      })
    }
  }

  const disconnectRoom = () => {
    room.value?.provider.destroy()
    room.value = undefined
  }

  return { tab, username, users, room, snackbars, createRoom, sendMessage, changeUsername, disconnectRoom }
})
