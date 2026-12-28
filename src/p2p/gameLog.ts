import type { Identity } from './crypto'
import type { Array as YArray, YArrayEvent } from 'yjs'
import { type Entry, gameIdOf, nextLinks, openEntry, sealEntry, sortEntries } from './entry'

export type LogAlert
  /** 共有ログから行動が削除された(手元の記録から復元される) */
  = | 'deleted'
  /** 署名や形式が正しくないデータが追加された(ゲームには反映されない) */
    | 'invalid'
  /** ブラウザに保存できず、再読み込みすると復帰できない可能性がある */
    | 'unsaved'

export interface LogStorage {
  load: () => unknown[]
  save: (raws: string[]) => void
}

interface Options {
  /** 検証済みの行動が増えたときに、増えた行動のゲーム ID を渡す */
  onChange: (games: Set<string>) => void
  onAlert: (alert: LogAlert) => void
  /** 共有ログに足りない行動を補うまでの待ち時間(ミリ秒) */
  repairDelay?: number
}

/**
 * 署名付きの追記専用ログ。
 *
 * 検証済みの行動は手元にも保持・保存するので、共有ログから消されても失われない。
 * 並び順はハッシュの参照から決まるため、共有ログ内の位置や重複には意味がない。
 */
export class GameLog {
  private readonly games = new Map<string, Map<string, Entry>>()
  private readonly raws = new Map<string, string>()
  private readonly processed = new Set<unknown>()
  /** 検証と追記を、必ず1つずつ順番に行うための待ち行列 */
  private queue: Promise<unknown> = Promise.resolve()
  private repairTimer: ReturnType<typeof setTimeout> | undefined
  private closed = false

  constructor (
    private readonly shared: YArray<unknown>,
    private readonly identity: Identity,
    private readonly storage: LogStorage,
    private readonly options: Options,
  ) {
    // 保存した記録を読めないまま進むと行動が分岐しうるので、失敗したら例外のまま中止する
    const saved = this.storage.load()
    this.shared.observe(this.onShared)
    void this.ingest([...saved, ...this.shared])
    this.scheduleRepair()
  }

  close (): void {
    this.closed = true
    clearTimeout(this.repairTimer)
    this.shared.unobserve(this.onShared)
  }

  gameIds (): string[] {
    return [...this.games.keys()]
  }

  entriesOf (game: string): Entry[] {
    return [...this.games.get(game)?.values() ?? []]
  }

  /**
   * 自分の行動を署名して追加する。game が null なら新しいゲームを始める。
   *
   * validate には追加後の全行動が渡る。例外を投げると、共有せずに取り消す。
   */
  append (game: string | null, payload: unknown, validate: (entries: Entry[]) => Promise<void>): Promise<Entry> {
    return this.enqueue(async () => {
      const entries = game === null ? [] : this.entriesOf(game)
      const links = nextLinks(sortEntries(entries).ordered, this.identity.publicKey)
      const entry = await sealEntry(this.identity, { game, ...links, payload })
      await validate([...entries, entry])
      if (this.closed) {
        throw new Error('Disconnected.')
      }
      this.add(entry)
      // 共有した行動を忘れて復帰すると、同じ直前の行動から分岐してしまうため、先に保存する
      this.save()
      this.shared.push([entry.raw])
      this.options.onChange(new Set([gameIdOf(entry)]))
      return entry
    })
  }

  private readonly onShared = (event: YArrayEvent<unknown>): void => {
    // このログから削除する正当な操作は存在しない
    if (event.changes.deleted.size > 0) {
      this.options.onAlert('deleted')
    }
    const added = event.changes.delta.flatMap(change => Array.isArray(change.insert) ? change.insert : [])
    if (added.length > 0) {
      void this.ingest(added)
    }
    this.scheduleRepair()
  }

  private enqueue<T> (task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task)
    this.queue = result.catch(() => {})
    return result
  }

  private ingest (raws: unknown[]): Promise<void> {
    return this.enqueue(async () => {
      const changed = new Set<string>()
      let invalid = false
      for (const raw of raws) {
        if (this.processed.has(raw)) {
          continue
        }
        this.processed.add(raw)
        const entry = await openEntry(raw)
        if (!entry) {
          invalid = true
        } else if (this.add(entry)) {
          changed.add(gameIdOf(entry))
        }
      }
      if (this.closed) {
        return
      }
      if (invalid) {
        this.options.onAlert('invalid')
      }
      if (changed.size > 0) {
        this.save()
        this.options.onChange(changed)
      }
    })
  }

  private add (entry: Entry): boolean {
    this.processed.add(entry.raw)
    if (this.raws.has(entry.hash)) {
      return false
    }
    this.raws.set(entry.hash, entry.raw)
    const id = gameIdOf(entry)
    const entries = this.games.get(id) ?? new Map<string, Entry>()
    entries.set(entry.hash, entry)
    this.games.set(id, entries)
    return true
  }

  private save (): void {
    try {
      this.storage.save([...this.raws.values()])
    } catch {
      this.options.onAlert('unsaved')
    }
  }

  /** 全員が再読み込みした場合や、行動が削除された場合に、手元の記録から共有ログを復元する */
  private scheduleRepair (): void {
    if (this.closed) {
      return
    }
    clearTimeout(this.repairTimer)
    // 全員が同時に同じ行動を補わないよう、待ち時間をずらす
    const delay = this.options.repairDelay ?? 2000
    this.repairTimer = setTimeout(() => {
      void this.enqueue(async () => {
        if (this.closed) {
          return
        }
        const present = new Set(this.shared)
        const missing = [...this.raws.values()].filter(raw => !present.has(raw))
        if (missing.length > 0) {
          this.shared.push(missing)
        }
      })
    }, delay * (1 + Math.random()))
  }
}
