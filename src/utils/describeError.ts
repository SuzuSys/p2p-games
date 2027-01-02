import { t } from '@/plugins/i18n'
import { CodedError } from './codedError'

/** ブラウザなどが出す想定外のエラーは、原文のまま表示する */
export function describeError (error: unknown): string {
  if (error instanceof CodedError) {
    return t(error.code)
  }
  return error instanceof Error ? error.message : String(error)
}
