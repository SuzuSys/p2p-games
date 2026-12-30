import * as Y from 'yjs'
import { generateStoredKey, type Identity, importIdentity } from '../crypto'
import { GameLog, type LogAlert } from '../gameLog'

export const REPAIR_DELAY = 10

/** 通信の代わりに、手動または自動で Y.Doc を同期する参加者 */
export class Peer {
  doc = new Y.Doc()
  shared = this.doc.getArray<unknown>('gameLog/v3')
  alerts: LogAlert[] = []
  saved: string[] = []
  log: GameLog

  private constructor (readonly identity: Identity, saved: string[] = []) {
    this.saved = saved
    this.log = new GameLog(this.shared, identity, {
      load: () => this.saved,
      save: raws => {
        this.saved = raws
      },
    }, {
      onChange: () => {},
      onAlert: alert => this.alerts.push(alert),
      repairDelay: REPAIR_DELAY,
    })
  }

  static async create (): Promise<Peer> {
    return new Peer(await importIdentity(await generateStoredKey()))
  }

  /** 保存した記録を持つ参加者 */
  static restore (identity: Identity, saved: string[]): Peer {
    return new Peer(identity, [...saved])
  }

  /** 再読み込み。保存した鍵とログだけが残り、Y.Doc は作り直される */
  reload (): Peer {
    this.log.close()
    this.doc.destroy()
    return new Peer(this.identity, this.saved)
  }
}

export function sync (...peers: Peer[]): void {
  for (let round = 0; round < 2; round++) {
    for (const from of peers) {
      for (const to of peers) {
        if (from !== to) {
          Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc)))
        }
      }
    }
  }
}
