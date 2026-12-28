import { z } from 'zod'
import { type Identity, sha256, verifySignature } from './crypto'

/** 別の用途の署名を、行動ログの署名として流用できないようにする */
const SIGNATURE_PREFIX = 'p2p-games/entry/v1\n'

const bodySchema = z.object({
  /** ゲームの ID(最初の行動のハッシュ)。最初の行動では null */
  game: z.string().nullable(),
  /** 行動した人の公開鍵 */
  author: z.string(),
  /** 同じゲームでの、自分の直前の行動 */
  prev: z.string().nullable(),
  /** 行動した時点で見えていた、他の人の最新の行動 */
  heads: z.array(z.string()),
  payload: z.unknown(),
})

const rawSchema = z.tuple([z.string(), z.string()])

/** 署名を確認済みの行動 */
export interface Entry extends z.infer<typeof bodySchema> {
  hash: string
  /** 共有・保存する形式。[本文, 署名] の JSON */
  raw: string
}

export function gameIdOf (entry: Entry): string {
  return entry.game ?? entry.hash
}

export async function sealEntry (identity: Identity, body: Omit<z.infer<typeof bodySchema>, 'author'>): Promise<Entry> {
  const full = { ...body, author: identity.publicKey }
  const text = JSON.stringify(full)
  const signature = await identity.sign(SIGNATURE_PREFIX + text)
  return { ...full, hash: await sha256(text), raw: JSON.stringify([text, signature]) }
}

/** 形式と署名を確認して読み込む。不正なら null */
export async function openEntry (raw: unknown): Promise<Entry | null> {
  if (typeof raw !== 'string') {
    return null
  }
  try {
    const [text, signature] = rawSchema.parse(JSON.parse(raw))
    const body = bodySchema.parse(JSON.parse(text))
    if (!await verifySignature(body.author, SIGNATURE_PREFIX + text, signature)) {
      return null
    }
    return { ...body, hash: await sha256(text), raw }
  } catch {
    return null
  }
}

function dependenciesOf (entry: Entry): Set<string> {
  const deps = new Set(entry.heads)
  if (entry.prev !== null) {
    deps.add(entry.prev)
  }
  if (entry.game !== null) {
    deps.add(entry.game)
  }
  return deps
}

/**
 * 1つのゲームの行動を、見えていた行動が必ず先に来る順に並べる。同時の行動はハッシュ順にし、
 * 届いた順によらず全員が同じ並びになるようにする。
 *
 * 見えていたはずの行動がまだ届いていないものは pending に入る。
 */
export function sortEntries (entries: readonly Entry[]): { ordered: Entry[], pending: Entry[] } {
  const remaining = new Map<Entry, number>()
  const dependents = new Map<string, Entry[]>()
  const ready: Entry[] = []

  for (const entry of entries) {
    const deps = dependenciesOf(entry)
    remaining.set(entry, deps.size)
    for (const dep of deps) {
      const list = dependents.get(dep)
      if (list) {
        list.push(entry)
      } else {
        dependents.set(dep, [entry])
      }
    }
    if (deps.size === 0) {
      ready.push(entry)
    }
  }

  const ordered: Entry[] = []
  while (ready.length > 0) {
    let min = 0
    for (let i = 1; i < ready.length; i++) {
      if (ready[i]!.hash < ready[min]!.hash) {
        min = i
      }
    }
    const [entry] = ready.splice(min, 1)
    ordered.push(entry!)
    remaining.delete(entry!)
    for (const dependent of dependents.get(entry!.hash) ?? []) {
      const count = remaining.get(dependent)! - 1
      remaining.set(dependent, count)
      if (count === 0) {
        ready.push(dependent)
      }
    }
  }
  return { ordered, pending: [...remaining.keys()] }
}

/** 次の行動に含める prev と heads */
export function nextLinks (ordered: readonly Entry[], author: string): { prev: string | null, heads: string[] } {
  const prev = ordered.findLast(entry => entry.author === author)?.hash ?? null
  const referenced = new Set(ordered.flatMap(entry => [...dependenciesOf(entry)]))
  const heads = ordered
    .map(entry => entry.hash)
    .filter(hash => hash !== prev && !referenced.has(hash))
  return { prev, heads }
}
