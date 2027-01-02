<template>
  <div class="overflow-y-auto px-3 py-4" data-testid="rule" :style="{ height: `${height}px` }">
    <div class="mx-auto space-y-4" style="max-width: 960px">
      <h1 class="font-bold text-xl">{{ t('rule.quick') }}</h1>

      <section class="space-y-2">
        <h2 class="font-bold text-lg">{{ t('rule.icons') }}</h2>

        <div class="gap-3 grid lg:grid-cols-3 sm:grid-cols-2">
          <v-card v-for="kind in AUCTION_KINDS" :key="kind" rounded="lg" variant="outlined">
            <div class="flex gap-3 items-center p-3">
              <auction-icon class="flex-none text-4xl" :kind="kind" />

              <div>
                <div class="font-bold">{{ kindName(kind) }}</div>
                <div class="text-sm">{{ t(`rule.${kind}`, numbers) }}</div>
              </div>
            </div>
          </v-card>
        </div>
      </section>

      <v-card rounded="lg" variant="outlined">
        <div class="p-3 space-y-2">
          <h2 class="font-bold text-lg">{{ t('rule.artists') }}</h2>
          <p class="text-sm">{{ t('rule.artistsNote') }}</p>

          <v-table class="table" density="compact">
            <thead>
              <tr>
                <th>{{ t('rule.priority') }}</th>
                <th>{{ t('rule.artist') }}</th>
                <th>{{ t('rule.total') }}</th>
                <th v-for="kind in AUCTION_KINDS" :key="kind"><auction-icon :kind="kind" /></th>
              </tr>
            </thead>

            <tbody>
              <tr v-for="(artist, i) in ARTISTS" :key="artist">
                <td>{{ i + 1 }}</td>
                <td><artist-label :artist="artist" /></td>
                <td class="font-bold">{{ countCards(artist) }}</td>
                <td v-for="kind in AUCTION_KINDS" :key="kind">{{ countCards(artist, kind) }}</td>
              </tr>
            </tbody>
          </v-table>
        </div>
      </v-card>

      <h1 class="font-bold pt-4 text-xl">{{ t('rule.details') }}</h1>

      <v-card v-for="section in SECTIONS" :key="section.title" rounded="lg" variant="outlined">
        <div class="p-3 space-y-3">
          <h2 class="font-bold text-lg">{{ t(section.title) }}</h2>

          <v-table v-if="section.title === 'rule.deal'" class="table" density="compact">
            <thead>
              <tr>
                <th>{{ t('rule.players') }}</th>
                <th v-for="round in ROUNDS" :key="round">R{{ round }}</th>
              </tr>
            </thead>

            <tbody>
              <tr v-for="(counts, players) in DEALS" :key="players">
                <td>{{ players }}</td>
                <td v-for="(count, round) in counts" :key="round">{{ count }}</td>
              </tr>
            </tbody>
          </v-table>

          <div v-if="section.title === 'rule.price'" class="flex flex-wrap gap-2">
            <v-chip
              v-for="(value, i) in RANK_VALUES"
              :key="value"
              color="primary"
              label
              variant="tonal"
            >
              {{ t('rule.rank', { rank: i + 1 }) }}: <strong class="ml-1">{{ value }}</strong>
            </v-chip>

            <v-chip label variant="tonal">{{ t('rule.unranked') }}: <strong class="ml-1">0</strong></v-chip>
          </div>

          <ul class="list-disc pl-5 space-y-1 text-sm">
            <li v-for="key in section.items" :key="key">{{ t(key, numbers) }}</li>
          </ul>

          <template v-if="section.title === 'rule.auctions'">
            <div v-for="(items, kind) in AUCTION_RULES" :key="kind">
              <h3 class="flex font-bold gap-2 items-center">
                <auction-icon :kind="kind" />
                {{ kindName(kind) }}
              </h3>

              <ul class="list-disc pl-5 space-y-1 text-sm">
                <li v-for="key in items" :key="key">{{ t(key, numbers) }}</li>
              </ul>
            </div>
          </template>

          <div v-if="section.title === 'rule.price'" class="space-y-2">
            <h3 class="flex font-bold gap-2 items-center">
              {{ t('rule.example') }}
              <artist-label :artist="EXAMPLE_ARTIST" />
            </h3>

            <v-table class="table" density="compact">
              <thead>
                <tr>
                  <th>{{ t('rule.round') }}</th>
                  <th>{{ t('rule.result') }}</th>
                  <th>{{ t('rule.value') }}</th>
                  <th>{{ t('rule.cardPrice') }}</th>
                </tr>
              </thead>

              <tbody>
                <tr v-for="({ rank, value, formula, price }, i) in example" :key="i">
                  <td>R{{ i + 1 }}</td>
                  <td>{{ t('rule.rank', { rank }) }}</td>
                  <td>{{ value }}</td>
                  <td>{{ formula }}<strong>{{ price }}</strong></td>
                </tr>
              </tbody>
            </v-table>
          </div>
        </div>
      </v-card>
    </div>
  </div>
</template>

<script setup lang="ts">
  import {
    ARTISTS, AUCTION_KINDS, type AuctionKind, CARDS, countCards, DEALS, INITIAL_MONEY, RANK_VALUES, ROUND_END_COUNT, ROUNDS,
  } from '@/games/modernArt/cards'
  import { priceExample } from '@/games/modernArt/engine'
  import { kindName } from '@/games/modernArt/labels'
  import { MAX_PLAYERS, MIN_PLAYERS } from '@/games/modernArt/session'
  import { type MessageKey, t } from '@/plugins/i18n'
  import ArtistLabel from './ArtistLabel.vue'
  import AuctionIcon from './AuctionIcon.vue'

  const { height } = defineProps<{ height: number }>()

  /** 文に埋め込む数字。ルールを変えたときに説明とずれないよう、すべて定義から取る */
  const numbers = {
    min: MIN_PLAYERS,
    max: MAX_PLAYERS,
    rounds: ROUNDS,
    money: INITIAL_MONEY,
    cards: CARDS.length,
    last: ROUND_END_COUNT,
    ranks: RANK_VALUES.length,
  }

  const SECTIONS: { title: MessageKey, items: MessageKey[] }[] = [
    { title: 'rule.flow', items: ['rule.flowPlayers', 'rule.flowGoal', 'rule.flowWin'] },
    { title: 'rule.deal', items: ['rule.dealEach', 'rule.dealKeep'] },
    { title: 'rule.turn', items: ['rule.turnPlay', 'rule.turnPay', 'rule.turnSelf', 'rule.turnFree', 'rule.turnNext', 'rule.turnLeft'] },
    { title: 'rule.auctions', items: ['rule.auctionLimit'] },
    { title: 'rule.roundEnd', items: ['rule.roundEndFifth', 'rule.roundEndCount', 'rule.roundEndDouble', 'rule.roundEndEmpty', 'rule.roundEndNext'] },
    { title: 'rule.price', items: ['rule.priceRank', 'rule.priceSum', 'rule.priceZero', 'rule.priceSell'] },
    { title: 'rule.app', items: ['rule.appSeats', 'rule.appMoney', 'rule.appLeave', 'rule.appCancel'] },
  ]

  const AUCTION_RULES: Record<AuctionKind, MessageKey[]> = {
    open: ['rule.openRaise', 'rule.openPass', 'rule.openTie'],
    onceAround: ['rule.onceAroundOrder', 'rule.onceAroundRaise'],
    sealed: ['rule.sealedAll', 'rule.sealedTie'],
    fixedPrice: ['rule.fixedPriceOrder', 'rule.fixedPriceSelf'],
    double: ['rule.doubleSecond', 'rule.doubleOthers', 'rule.doubleNobody'],
  }

  const EXAMPLE_ARTIST = 'yoko'
  const example = priceExample([1, 4, 2])
</script>

<style scoped>
.table {
  background: transparent;
}

.table :deep(:is(th, td)) {
  padding: 0 6px;
}
</style>
