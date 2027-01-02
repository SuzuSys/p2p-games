/** 画家。並び順がそのまま同数時の優先順位(先頭が有利)になる */
export const ARTISTS = ['liteMetal', 'yoko', 'christinP', 'karlGitter', 'krypto'] as const
export type Artist = (typeof ARTISTS)[number]

/** 公開競り / 一声 / 入札 / 指し値 / ダブルオークション */
export const AUCTION_KINDS = ['open', 'onceAround', 'sealed', 'fixedPrice', 'double'] as const
export type AuctionKind = (typeof AUCTION_KINDS)[number]

export interface Card {
  artist: Artist
  kind: AuctionKind
}

/** 画家ごとの枚数。並びは AUCTION_KINDS と同じ */
const CARD_COUNTS: Record<Artist, readonly number[]> = {
  liteMetal: [2, 3, 2, 3, 2],
  yoko: [3, 2, 3, 3, 2],
  christinP: [3, 3, 3, 3, 2],
  karlGitter: [3, 3, 3, 3, 3],
  krypto: [4, 3, 3, 3, 3],
}

/** 全70枚。配列の添字がカード番号になる */
export const CARDS: readonly Card[] = ARTISTS.flatMap(artist =>
  AUCTION_KINDS.flatMap((kind, i) =>
    Array.from({ length: CARD_COUNTS[artist][i]! }, () => ({ artist, kind })),
  ),
)

/** ある画家の枚数。kind を指定すると、その競り方式だけを数える */
export function countCards (artist: Artist, kind?: AuctionKind): number {
  return CARDS.filter(card => card.artist === artist && (kind === undefined || card.kind === kind)).length
}

/** プレイ人数ごとの、各ラウンド開始時に1人へ配る枚数 */
export const DEALS: Record<number, readonly number[]> = {
  3: [10, 6, 6, 0],
  4: [9, 4, 4, 0],
  5: [8, 3, 3, 0],
}

export const ROUNDS = 4
export const INITIAL_MONEY = 100
/** 同じ画家のこの枚数目が出たら、競りをせずにラウンドを終了する */
export const ROUND_END_COUNT = 5
/** 1〜3位の画家の評価額 */
export const RANK_VALUES = [30, 20, 10] as const
