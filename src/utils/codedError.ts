import type { MessageKey } from '@/plugins/i18n'

/** 表示するときに、その時点の言語へ訳せるエラー */
export class CodedError extends Error {
  constructor (readonly code: MessageKey) {
    super(code)
  }
}
