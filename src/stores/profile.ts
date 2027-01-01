import { defineStore } from 'pinia'
import { ref, shallowRef, watch } from 'vue'
import { type BrowserProfile, openProfile } from '@/p2p/browserStorage'
import { type RoomStore, useAppStore } from './app'

export interface Session {
  room: RoomStore
  profile: BrowserProfile
}

/**
 * 接続中の部屋で使う、このブラウザの鍵と保存領域。ゲームとチャットで共有する。
 *
 * session を監視する側は flush: 'sync' を指定し、onCleanup でログを閉じること。
 * 鍵を解放する前に、必ずすべてのログが閉じているようにするため。
 */
export const useProfileStore = defineStore('profile', () => {
  const app = useAppStore()

  const session = shallowRef<Session>()
  const error = ref('')

  watch(() => app.room, async (room, _, onCleanup) => {
    let active = true
    let profile: BrowserProfile | undefined
    onCleanup(() => {
      active = false
      session.value = undefined
      error.value = ''
      profile?.release()
    })
    if (!room) {
      return
    }
    try {
      const opened = await openProfile(room.roomId)
      if (!active) {
        opened.release()
        return
      }
      profile = opened
      session.value = { room, profile }
    } catch (error_) {
      if (active) {
        error.value = error_ instanceof Error ? error_.message : String(error_)
      }
    }
  }, { immediate: true })

  return { session, error }
})
