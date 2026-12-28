import type { Array as YArray, YEvent } from 'yjs'

export type ChatViolation
  = | { type: 'inserted', count: number }
    | { type: 'deleted', count: number }
    | { type: 'modified', index: number }

/**
 * チャットへの「末尾への追加」以外の操作を検出する。
 * observeDeep のコールバック内で同期的に呼び出すこと。
 */
export function detectChatViolations (
  yChats: YArray<any>,
  events: YEvent<any>[],
): ChatViolation[] {
  let inserted = 0
  let deleted = 0
  const modified = new Set<number>()

  for (const event of events) {
    // 追加済みメッセージの内部が変更された(新規メッセージの追加では発火しない)
    if (event.target !== yChats) {
      modified.add(Number(event.path[0]))
      continue
    }

    // 同時送信では正当なメッセージも最後尾にならないことがあるため、位置ではなく
    // rightOrigin(挿入時に右隣にあった要素)で、末尾に追加されたかを判定する
    for (const item of event.changes.added) {
      if (item.rightOrigin !== null) {
        inserted += item.length
      }
    }

    for (const change of event.changes.delta) {
      deleted += change.delete ?? 0
    }
  }

  const violations: ChatViolation[] = []
  if (inserted > 0) {
    violations.push({ type: 'inserted', count: inserted })
  }
  if (deleted > 0) {
    violations.push({ type: 'deleted', count: deleted })
  }
  for (const index of modified) {
    violations.push({ type: 'modified', index })
  }
  return violations
}

export function describeChatViolation (violation: ChatViolation): string {
  switch (violation.type) {
    case 'inserted': {
      return `${violation.count} message(s) inserted before the end`
    }
    case 'deleted': {
      return `${violation.count} message(s) deleted`
    }
    case 'modified': {
      return `message #${violation.index + 1} modified`
    }
  }
}
