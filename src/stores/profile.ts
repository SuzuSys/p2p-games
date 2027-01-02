import { defineStore } from 'pinia'
import { computed, shallowRef, watch } from 'vue'
import { type BrowserProfile, openProfile } from '@/p2p/browserStorage'
import { describeError } from '@/utils/describeError'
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
  const failure = shallowRef<unknown>()
  const error = computed(() => failure.value === undefined ? '' : describeError(failure.value))

  watch(() => app.room, async (room, _, onCleanup) => {
    let active = true
    let profile: BrowserProfile | undefined
    onCleanup(() => {
      active = false
      session.value = undefined
      failure.value = undefined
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
        failure.value = error_
      }
    }
  }, { immediate: true })

  return { session, error }
})
