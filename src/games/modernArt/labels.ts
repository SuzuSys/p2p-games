import type { Artist, AuctionKind } from './cards'
import type { HistoryItem } from './session'
import { t } from '@/plugins/i18n'
import { CARDS } from './cards'

export const ARTIST_NAMES: Record<Artist, string> = {
  liteMetal: 'Lite Metal',
  yoko: 'Yoko',
  christinP: 'Christin P.',
  karlGitter: 'Karl Gitter',
  krypto: 'Krypto',
}

/** Vuetify の色名は settings.scss で無効にしているため、色の値で指定する */
export const ARTIST_COLORS: Record<Artist, string> = {
  liteMetal: '#FFA000',
  yoko: '#4CAF50',
  christinP: '#F44336',
  karlGitter: '#2196F3',
  krypto: '#AB47BC',
}

export function kindName (kind: AuctionKind): string {
  return t(`kind.${kind}`)
}

function cardName (card: number): string {
  const { artist, kind } = CARDS[card]!
  return t('log.card', { artist: ARTIST_NAMES[artist], kind: kindName(kind) })
}

/** 行動した人の名前に続ける文 */
export function describeHistory ({ payload, stale }: HistoryItem): string {
  const text = describePayload(payload)
  return stale ? t('log.late', { text }) : text
}

function describePayload (payload: HistoryItem['payload']): string {
  switch (payload.type) {
    case 'cancel': {
      return t('log.cancel')
    }
    case 'commit': {
      return t('log.commit')
    }
    case 'reveal': {
      return t('log.reveal', { amount: payload.amount })
    }
    case 'action': {
      const { action } = payload
      switch (action.type) {
        case 'play': {
          return t('log.play', { card: cardName(action.card) })
        }
        case 'addSecond': {
          return t('log.addSecond', { card: cardName(action.card) })
        }
        case 'declineSecond': {
          return t('log.declineSecond')
        }
        case 'openBid':
        case 'bid': {
          return t('log.bid', { amount: action.amount })
        }
        case 'setPrice': {
          return t('log.setPrice', { price: action.price })
        }
        case 'buy': {
          return t('log.buy')
        }
        default: {
          return t('log.pass')
        }
      }
    }
  }
}
