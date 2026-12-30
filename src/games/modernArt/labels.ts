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

export const ARTIST_COLORS: Record<Artist, string> = {
  liteMetal: 'amber-darken-2',
  yoko: 'green',
  christinP: 'red',
  karlGitter: 'blue',
  krypto: 'pink',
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
    case 'accept': {
      return 'joined'
    }
    case 'leave': {
      return 'left'
    }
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
