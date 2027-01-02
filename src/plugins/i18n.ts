import type { Reason } from '@/games/modernArt/reasons'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import ja from '@/locales/ja'
import reasonsJa from '@/locales/reasons.ja'

type Messages = typeof en
export type Locale = 'en' | 'ja'
/** 'log.bid' のような、文の種類 */
export type MessageKey = { [G in keyof Messages]: `${G}.${keyof Messages[G] & string}` }[keyof Messages]

const STORAGE_KEY = 'p2p-games:locale'

/** 選んだ言語があればそれを、なければブラウザの言語を使う */
export function detectLocale (saved: string | null, language: string | undefined): Locale {
  if (saved === 'en' || saved === 'ja') {
    return saved
  }
  return language?.toLowerCase().split('-', 1)[0] === 'ja' ? 'ja' : 'en'
}

function loadLocale (): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

const i18n = createI18n({
  legacy: false,
  locale: detectLocale(loadLocale(), globalThis.navigator?.language),
  fallbackLocale: 'en',
  messages: { en, ja },
})

export default i18n

export function currentLocale (): Locale {
  return i18n.global.locale.value
}

export function setLocale (locale: Locale): void {
  i18n.global.locale.value = locale
  try {
    localStorage.setItem(STORAGE_KEY, locale)
  } catch {
    // 保存できなくても、このページを開いている間は切り替わる
  }
}

/** 今の言語の文。テンプレートや computed の中で使えば、言語を切り替えたときに更新される */
export function t (key: MessageKey, params: Record<string, string | number> = {}): string {
  return i18n.global.t(key, params)
}

export function listNames (names: string[]): string {
  return names.join(currentLocale() === 'ja' ? '、' : ', ')
}

/** ルール違反の説明。誰によるものか分からなければ name は null */
export function describeViolation (reason: Reason, name: string | null): string {
  const text = currentLocale() === 'ja' ? reasonsJa[reason] : reason
  return name === null ? text : `${name}: ${text}`
}
