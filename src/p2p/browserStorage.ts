import type { LogStorage } from './gameLog'
import { CodedError } from '@/utils/codedError'
import { generateStoredKey, type Identity, importIdentity } from './crypto'

const PREFIX = 'p2p-games'

function lock (name: string): Promise<(() => void) | null> {
  return new Promise((resolve, reject) => {
    navigator.locks.request(name, { ifAvailable: true }, granted => {
      if (!granted) {
        resolve(null)
        return
      }
      // この Promise が終わるまでロックが保持される。タブを閉じると自動で解放される
      return new Promise<void>(release => resolve(release))
    }).catch(reject)
  })
}

export interface BrowserProfile {
  identity: Identity
  log: LogStorage
  /** 入札の公開に必要な値など、他の人に見せない値 */
  getSecret: (name: string) => string | null
  setSecret: (name: string, value: string) => void
  release: () => void
}

/**
 * 部屋ごとの鍵とログを、このブラウザの保存領域から読み込む。なければ作る。
 *
 * 同じブラウザの複数のタブが同じ鍵を使うと行動が分岐するため、タブごとに別の番号を割り当てる。
 * 再読み込みしたタブは、同じ番号(=同じ本人)に戻る。
 */
export async function openProfile (roomId: string): Promise<BrowserProfile> {
  if (!globalThis.isSecureContext) {
    throw new CodedError('error.insecure')
  }
  const slotKey = `${PREFIX}:${roomId}:slot`
  const preferred = Number(sessionStorage.getItem(slotKey) ?? 0)

  for (let i = -1; ; i++) {
    const slot = i === -1 ? preferred : i
    const base = `${PREFIX}:${roomId}:${slot}`
    const release = await lock(base)
    if (!release) {
      continue
    }
    try {
      sessionStorage.setItem(slotKey, String(slot))
      let key = localStorage.getItem(`${base}:key`)
      if (key === null) {
        key = await generateStoredKey()
        localStorage.setItem(`${base}:key`, key)
      }
      return {
        identity: await importIdentity(key),
        log: {
          load: () => {
            const saved: unknown = JSON.parse(localStorage.getItem(`${base}:log/v3`) ?? '[]')
            return Array.isArray(saved) ? saved : []
          },
          save: raws => localStorage.setItem(`${base}:log/v3`, JSON.stringify(raws)),
        },
        getSecret: name => localStorage.getItem(`${base}:secret:${name}`),
        setSecret: (name, value) => localStorage.setItem(`${base}:secret:${name}`, value),
        release,
      }
    } catch (error) {
      release()
      throw error
    }
  }
}
