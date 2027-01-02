import type { ColorType } from '@/plugins/vuetify'
import type { Awareness } from 'y-protocols/awareness'
// Utilities
import { defineStore } from 'pinia'
import Peer from 'simple-peer/simplepeer.min.js'
import { ref, type Ref, shallowRef } from 'vue'
import { WebrtcProvider } from 'y-webrtc'
import { Doc } from 'yjs'
import { z } from 'zod'
import { installChunking } from '@/p2p/chunking'
import { t } from '@/plugins/i18n'

// 接続を作る前に、大きなログを送れるようにする
installChunking(Peer)

export interface RoomStore {
  roomId: string
  password: string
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
    /** ゲームの行動とチャットに署名する鍵。準備ができるまでは存在しない */
    publicKey: z.string().optional(),
  }),
)

export const tabs = {
  home: 'Home',
  chat: 'Chat',
  game: 'Modern Art',
  rule: 'Rule',
} as const

export const useAppStore = defineStore('app', () => {
  const tab: Ref<(keyof typeof tabs)[number]> = ref('Home')
  const username = ref('')
  // Yjs の内部データを Vue が監視すると壊れるため、中身は監視しない
  const room = shallowRef<RoomStore>()
  const snackbars: Ref<Snackbar[]> = ref([])
  const users: Ref<z.infer<typeof awarenessStatusSchema>> = ref(new Map())

  const createRoom = (roomId: string, password: string) => {
    const yDoc = new Doc()

    yDoc.on('afterTransaction', tr => {
      console.log(tr.changed)
    })

    const provider = new WebrtcProvider(roomId, yDoc, {
      password,
      signaling: [import.meta.env.VITE_SIGNALING],
    })

    provider.on('synced', _ => snackbars.value.push({
      text: t('notice.synced'),
      color: 'success',
    }))

    provider.on('peers', arg => {
      console.log(arg)
    })

    const awareness = provider.awareness

    awareness.setLocalStateField('user', {
      username: username.value,
    } as z.infer<typeof awarenessLocalStateSchema>)

    users.value = awarenessStatusSchema.parse(awareness.getStates())

    awareness.on('change', () => {
      users.value = awarenessStatusSchema.parse(awareness.getStates())
    })

    room.value = {
      roomId, password, yDoc, provider, awareness,
    }
  }

  const changeUsername = (name: string) => {
    username.value = name
    room.value?.awareness.setLocalStateField('user', {
      username: name,
    } as z.infer<typeof awarenessLocalStateSchema>)
  }

  const disconnectRoom = () => {
    room.value?.provider.destroy()
    room.value = undefined
  }

  return { tab, username, users, room, snackbars, createRoom, changeUsername, disconnectRoom }
})
