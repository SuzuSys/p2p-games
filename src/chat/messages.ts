import { z } from 'zod'
import { type Entry, sortEntries } from '@/p2p/entry'

/** 署名付きログの中での、チャットの ID。ゲームの ID とは重ならない */
export const CHAT_ID = 'chat'

export const MESSAGE_MAX = 4000
export const USERNAME_MAX = 8

const nameSchema = z.string().trim().min(1).max(USERNAME_MAX)

export const chatPayloadSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message'), name: nameSchema, message: z.string().trim().min(1).max(MESSAGE_MAX) }),
  /** 発言した後に、名前を変えた */
  z.object({ type: z.literal('rename'), name: nameSchema }),
])
export type ChatPayload = z.infer<typeof chatPayloadSchema>

export interface ChatMessage {
  hash: string
  /** 発言した人の公開鍵 */
  author: string
  message: string
  name: string
  /** 違う人が同じ名前を使っているときに、区別するための印 */
  tag: string | null
}

export interface ChatView {
  messages: ChatMessage[]
  /** 署名した本人が最後に名乗った名前。公開鍵ごと */
  names: Map<string, string>
  /** それより前の発言が、まだ届いていないものがある */
  incomplete: boolean
  /** 署名は正しいが、形式が正しくないものの数 */
  malformed: number
}

/** 見た目で区別できない違い(大文字と小文字、全角と半角、見えない文字)を無視する */
function normalize (name: string): string {
  return name.normalize('NFKC').replaceAll(/[\s\p{C}\p{Default_Ignorable_Code_Point}]/gu, '').toLowerCase()
}

/**
 * ログから、全員が同じ並びになるチャットを組み立てる。
 *
 * 名前は署名付きのものだけを使う。Awareness の名前は、他人の公開鍵を添えて偽れるため使わない。
 */
export function readChat (entries: readonly Entry[]): ChatView {
  const { ordered, pending } = sortEntries(entries)
  const names = new Map<string, string>()
  const sent: Pick<ChatMessage, 'hash' | 'author' | 'message'>[] = []
  let malformed = 0
  // 届いた順によらず同じ並びにするため、前の発言を待っているものはハッシュ順で末尾に置く
  const waiting = pending.toSorted((a, b) => a.hash < b.hash ? -1 : 1)
  for (const { hash, author, payload } of [...ordered, ...waiting]) {
    const { success, data } = chatPayloadSchema.safeParse(payload)
    if (!success) {
      malformed++
      continue
    }
    names.set(author, data.name)
    if (data.type === 'message') {
      sent.push({ hash, author, message: data.message })
    }
  }

  const users = new Map<string, number>()
  for (const name of names.values()) {
    users.set(normalize(name), (users.get(normalize(name)) ?? 0) + 1)
  }
  const messages = sent.map(item => {
    const name = names.get(item.author)!
    return { ...item, name, tag: users.get(normalize(name))! > 1 ? `#${item.author.slice(0, 4)}` : null }
  })
  return { messages, names, incomplete: pending.length > 0, malformed }
}
