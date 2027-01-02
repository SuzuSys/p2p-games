import type { Artist, AuctionKind } from './cards'
import type { HistoryItem } from './session'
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

export const KIND_NAMES: Record<AuctionKind, string> = {
  open: 'Open',
  onceAround: 'Once around',
  sealed: 'Sealed',
  fixedPrice: 'Fixed price',
  double: 'Double',
}

function cardName (card: number): string {
  const { artist, kind } = CARDS[card]!
  return `${ARTIST_NAMES[artist]} (${KIND_NAMES[kind]})`
}

export function describeHistory ({ payload, stale }: HistoryItem): string {
  const text = describePayload(payload)
  return stale ? `${text} (too late)` : text
}

function describePayload (payload: HistoryItem['payload']): string {
  switch (payload.type) {
    case 'cancel': {
      return 'canceled the game'
    }
    case 'commit': {
      return 'placed a sealed bid'
    }
    case 'reveal': {
      return `revealed ${payload.amount}`
    }
    case 'action': {
      const { action } = payload
      switch (action.type) {
        case 'play': {
          return `played ${cardName(action.card)}`
        }
        case 'addSecond': {
          return `added ${cardName(action.card)}`
        }
        case 'declineSecond': {
          return 'did not add a second card'
        }
        case 'openBid':
        case 'bid': {
          return `bid ${action.amount}`
        }
        case 'setPrice': {
          return `set the price to ${action.price}`
        }
        case 'buy': {
          return 'bought it'
        }
        default: {
          return 'passed'
        }
      }
    }
  }
}
