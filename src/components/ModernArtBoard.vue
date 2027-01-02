<template>
  <div class="space-y-1 sm:space-y-2">
    <div class="flex gap-2 items-center px-2 rounded" :class="{ 'bg-primary': store.myTurn }" data-testid="header">
      <h1 class="text-lg">
        <template v-if="view.status === 'preparing'">Preparing</template>
        <template v-else>Round {{ state.round }} / {{ ROUNDS }}</template>
      </h1>

      <span v-if="store.myTurn" class="font-bold">Your turn</span>

      <v-chip v-if="store.mySeat === -1" prepend-icon="mdi-eye" size="small" variant="tonal">Spectating</v-chip>
      <v-spacer />
      <cancel-game v-if="!over && store.mySeat !== -1" :id="view.id" />
      <v-btn v-if="over" size="small" variant="text" @click="store.closeEnded">Close</v-btn>
    </div>

    <v-alert
      v-if="store.missing.length > 0"
      density="compact"
      :text="t('game.reconnecting', { names: listNames(store.missing.map(player => player.name)) })"
      type="warning"
      variant="tonal"
    />

    <v-alert
      v-if="view.violation !== null"
      density="compact"
      :text="t('game.broken', { reason: describeViolation(view.violation, view.violator) })"
      type="error"
      variant="tonal"
    />

    <v-alert
      v-if="view.canceledBy !== null"
      density="compact"
      :text="t('game.canceledBy', { name: nameOf(view.canceledBy) })"
      type="warning"
      variant="tonal"
    />

    <v-alert
      v-if="phase.type === 'finished'"
      density="compact"
      :text="finalMoney"
      :title="t('game.winner', { names: namesOf(phase.winners) })"
      type="success"
      variant="tonal"
    />

    <div v-if="verification" class="flex gap-2 items-center" data-testid="verification">
      <v-icon :color="verification.color" :icon="verification.icon" />
      <span>{{ verification.text }}</span>
    </div>

    <div v-if="view.status === 'preparing'" class="space-y-2" data-testid="preparing">
      <v-progress-linear color="primary" :model-value="preparation.percent" />
      <div>{{ preparation.text }}</div>
    </div>

    <div v-if="started" class="gap-x-6 gap-y-2 grid sm:grid-cols-2">
      <v-table class="players table" density="compact">
        <thead>
          <tr>
            <th>Player</th>
            <th>Bought this round</th>
          </tr>
        </thead>

        <tbody>
          <tr v-for="(player, seat) in view.players" :key="player.key">
            <td>
              <div class="flex gap-1 items-center">
                <!-- 手番が変わっても名前が動かないよう、砂時計の場所を空けておく -->
                <span class="flex-none hourglass">
                  <v-icon v-if="waiting.includes(seat)" aria-label="Waiting" icon="mdi-timer-sand" size="16" />
                </span>

                <span class="truncate" :title="player.name">{{ player.name }}</span>

                <span class="flex flex-none gap-1 items-center ml-1" title="Cards in hand">
                  <v-icon aria-label="Cards in hand:" icon="mdi-cards" size="16" />
                  {{ state.hands[seat]!.length }}
                </span>
              </div>
            </td>

            <td>
              <div class="flex flex-wrap gap-1 py-1">
                <v-chip
                  v-for="{ artist, count } in bought[seat]"
                  :key="artist"
                  :color="ARTIST_COLORS[artist]"
                  size="small"
                  variant="tonal"
                >
                  <template #prepend>
                    <v-avatar :color="ARTIST_COLORS[artist]" start style="color: #000">{{ count }}</v-avatar>
                  </template>

                  {{ ARTIST_NAMES[artist] }}
                </v-chip>
              </div>
            </td>
          </tr>
        </tbody>
      </v-table>

      <v-table class="table" density="compact">
        <thead>
          <tr>
            <th>Artist</th>
            <th v-for="round in ROUNDS" :key="round">R{{ round }}</th>
          </tr>
        </thead>

        <tbody>
          <tr v-for="artist in ARTISTS" :key="artist">
            <td>
              <span class="artist" :style="{ color: ARTIST_COLORS[artist] }">{{ ARTIST_NAMES[artist] }}</span>
            </td>

            <td v-for="round in ROUNDS" :key="round">{{ state.values[round - 1]?.[artist] ?? '' }}</td>
          </tr>
        </tbody>
      </v-table>
    </div>

    <div v-if="view.status === 'active'" class="action space-y-1 sm:space-y-2" data-testid="action">
      <div v-if="lot.length > 0" class="flex flex-wrap gap-2 items-center">
        <span>On sale:</span>
        <art-card v-for="card in lot" :key="card" :card="card" />
      </div>

      <div class="text-sm sm:text-base">{{ message }}</div>

      <div v-if="store.canAct" class="flex flex-wrap gap-2 items-center">
        <template v-if="needsAmount">
          <v-text-field
            v-model.number="amount"
            density="compact"
            hide-details
            :label="phase.type === 'fixedPrice' ? 'Price' : 'Bid'"
            :max="money"
            max-width="140"
            :min="minimum"
            type="number"
            variant="outlined"
          />

          <v-btn color="primary" :disabled="!validAmount" variant="outlined" @click="submitAmount">
            {{ phase.type === 'fixedPrice' ? 'Set price' : 'Bid' }}
          </v-btn>
        </template>

        <v-btn
          v-if="phase.type === 'fixedPrice' && phase.price !== null"
          color="primary"
          :disabled="phase.price > money"
          variant="outlined"
          @click="store.act({ type: 'buy' })"
        >
          Buy for {{ phase.price }}
        </v-btn>

        <v-btn v-if="canPass" variant="outlined" @click="pass">
          {{ phase.type === 'addSecond' ? 'Do not add' : 'Pass' }}
        </v-btn>
      </div>
    </div>

    <div v-if="started && !over && store.mySeat !== -1" class="space-y-1 sm:space-y-2">
      <div class="flex items-center justify-between">
        <span>Your hand</span>

        <span class="flex gap-2 items-center">
          Cash
          <span class="border border-current px-2 rounded font-bold text-lg" data-testid="cash">{{ money }}</span>
        </span>
      </div>

      <div class="flex flex-wrap gap-1 sm:gap-2" data-testid="hand">
        <template v-for="{ slot, card } in hand" :key="slot">
          <v-btn
            v-if="card !== undefined"
            class="card text-none"
            :disabled="!playable(card)"
            variant="text"
            @click="playCard(slot)"
          >
            <art-card :card="card" />
          </v-btn>

          <v-chip v-else label prepend-icon="mdi-lock" variant="outlined">Opening</v-chip>
        </template>
      </div>
    </div>

    <!-- 終わったら、手札の代わりに次のゲームの準備を表示する -->
    <slot v-if="over" />
  </div>
</template>

<script setup lang="ts">
  import { computed, ref, watch } from 'vue'
  import { ARTISTS, CARDS, ROUNDS } from '@/games/modernArt/cards'
  import { currentOpenBid } from '@/games/modernArt/engine'
  import { ARTIST_COLORS, ARTIST_NAMES } from '@/games/modernArt/labels'
  import { type GameView, isDealing, isOver, waitingSeats } from '@/games/modernArt/session'
  import { describeViolation, listNames, t } from '@/plugins/i18n'
  import { useModernArtStore } from '@/stores/modernArt'
  import ArtCard from './ArtCard.vue'
  import CancelGame from './CancelGame.vue'

  const { view } = defineProps<{ view: GameView }>()

  const store = useModernArtStore()

  const state = computed(() => view.state)
  const phase = computed(() => view.state.phase)
  const waiting = computed(() => waitingSeats(view))
  const money = computed(() => state.value.money[store.mySeat] ?? 0)
  /** このラウンドで獲得した枚数。席ごと、画家ごと */
  const bought = computed(() => state.value.collections.map(cards => ARTISTS
    .map(artist => ({ artist, count: cards.filter(card => CARDS[card]!.artist === artist).length }))
    .filter(({ count }) => count > 0)))
  const finalMoney = computed(() => listNames(view.players
    .map(({ name }, seat) => ({ name, money: state.value.money[seat]! }))
    .toSorted((a, b) => b.money - a.money)
    .map(({ name, money }) => `${name} ${money}`)))
  const hand = computed(() => store.hand.toSorted((a, b) => (a.card ?? Infinity) - (b.card ?? Infinity)))

  const over = computed(() => isOver(view))
  /** 抽選と配札が終わり、盤面を表示できる */
  const started = computed(() => view.setup.locked.length > 0 && view.status !== 'preparing')

  const preparation = computed(() => {
    const { envelopes, numbers, decks, deals } = view.setup
    const players = view.players.length
    const names = namesOf(waiting.value)
    const done = [...envelopes, ...numbers, ...decks, ...(deals[0] ?? []).filter(Boolean)].filter(item => item !== null).length
    const text = numbers.includes(null)
      ? t('game.drawingLots', { names })
      : (decks.length < players * 2 ? t('game.shuffling', { names }) : t('game.dealing', { names }))
    return { text, percent: done / (players * 5) * 100 }
  })

  const verification = computed(() => {
    if (view.status !== 'finished') {
      return
    }
    switch (store.verified.get(view.start)) {
      case 'ok': {
        return { text: t('game.verified'), color: 'success', icon: 'mdi-shield-check' }
      }
      case 'failed': {
        return { text: t('game.notVerified'), color: 'error', icon: 'mdi-shield-alert' }
      }
      case 'checking': {
        return { text: t('game.verifying'), color: undefined, icon: 'mdi-shield-search' }
      }
      default: {
        const names = view.players.filter((_, seat) => view.setup.secrets[seat] === null).map(player => player.name)
        return { text: t('game.waitingToVerify', { names: listNames(names) }), color: undefined, icon: 'mdi-shield-search' }
      }
    }
  })

  const lot = computed(() => {
    if ('cards' in phase.value) {
      return phase.value.cards
    }
    return phase.value.type === 'addSecond' ? [phase.value.card] : []
  })

  function nameOf (seat: number): string {
    return view.players[seat]!.name
  }

  function namesOf (seats: number[]): string {
    return listNames(seats.map(seat => nameOf(seat)))
  }

  const message = computed(() => {
    const names = namesOf(waiting.value)
    if (isDealing(view)) {
      return t('game.dealing', { names })
    }
    switch (phase.value.type) {
      case 'play': {
        return t('turn.play', { names })
      }
      case 'addSecond': {
        return t('turn.addSecond', { names })
      }
      case 'open': {
        const { seat, amount } = currentOpenBid(state.value)!
        return t('turn.open', { auctioneer: nameOf(phase.value.auctioneer), amount, bidder: nameOf(seat), names })
      }
      case 'onceAround': {
        const { seat, amount } = phase.value.high
        return t('turn.onceAround', { auctioneer: nameOf(phase.value.auctioneer), amount, bidder: nameOf(seat), names })
      }
      case 'sealed': {
        return t('turn.sealed', { auctioneer: nameOf(phase.value.auctioneer), names })
      }
      case 'fixedPrice': {
        return phase.value.price === null
          ? t('turn.setPrice', { names })
          : t('turn.fixedPrice', { auctioneer: nameOf(phase.value.auctioneer), price: phase.value.price, names })
      }
      default: {
        return ''
      }
    }
  })

  const minimum = computed(() => {
    switch (phase.value.type) {
      case 'open': {
        return currentOpenBid(state.value)!.amount + 1
      }
      case 'onceAround': {
        return phase.value.high.amount + 1
      }
      default: {
        return 0
      }
    }
  })
  const needsAmount = computed(() =>
    ['open', 'onceAround', 'sealed'].includes(phase.value.type)
    || (phase.value.type === 'fixedPrice' && phase.value.price === null))
  const canPass = computed(() =>
    ['open', 'onceAround', 'addSecond'].includes(phase.value.type)
    || (phase.value.type === 'fixedPrice' && phase.value.price !== null))

  const amount = ref<number | string>(0)
  watch(minimum, value => {
    amount.value = value
  }, { immediate: true })
  const validAmount = computed(() =>
    typeof amount.value === 'number'
    && Number.isInteger(amount.value)
    && amount.value >= minimum.value
    && amount.value <= money.value)

  async function submitAmount (): Promise<void> {
    const value = Number(amount.value)
    switch (phase.value.type) {
      case 'open': {
        await store.act({ type: 'openBid', amount: value, target: currentOpenBid(state.value)! })
        break
      }
      case 'onceAround': {
        await store.act({ type: 'bid', amount: value })
        break
      }
      case 'sealed': {
        await store.commitBid(value)
        break
      }
      case 'fixedPrice': {
        await store.act({ type: 'setPrice', price: value })
        break
      }
    }
  }

  async function pass (): Promise<void> {
    switch (phase.value.type) {
      case 'open': {
        await store.act({ type: 'openPass', target: currentOpenBid(state.value)! })
        break
      }
      case 'addSecond': {
        await store.act({ type: 'declineSecond' })
        break
      }
      default: {
        await store.act({ type: 'pass' })
      }
    }
  }

  function playable (card: number): boolean {
    if (!store.canAct) {
      return false
    }
    if (phase.value.type === 'addSecond') {
      const { artist, kind } = CARDS[card]!
      return artist === CARDS[phase.value.card]!.artist && kind !== 'double'
    }
    return phase.value.type === 'play'
  }

  async function playCard (slot: number): Promise<void> {
    await store.playCard(phase.value.type === 'addSecond' ? 'addSecond' : 'play', slot)
  }
</script>

<style scoped>
.table {
  --v-table-header-height: 24px;
  --v-table-row-height: 24px;
  background: transparent;
}

.table :deep(:is(th, td)) {
  padding: 0 6px;
}

.players :deep(table) {
  table-layout: fixed;
}

/* 長い名前は、この幅に収まるように省略される */
.players th:first-child {
  width: 148px;
}

/* 獲得数のチップと同じ色にし、角と左端の帯で、押せない行の見出しだと分かるようにする */
.artist {
  display: block;
  width: 88px;
  padding-left: 6px;
  border-left: 4px solid currentColor;
  background-color: color-mix(in srgb, currentColor 12%, transparent);
  font-size: 12px;
  font-weight: 500;
  line-height: 20px;
  white-space: nowrap;
}

.hourglass {
  width: 16px;
}

/* 手番が変わっても手札の位置が動かないよう、操作欄の高さを確保する */
.action {
  min-height: 120px;
}

.card {
  min-width: 0;
  height: auto;
  padding: 0;
}

/* 手番でないときも、入札の判断のために手札を読めるようにする */
.card:disabled {
  opacity: 0.75;
}

@media (min-width: 600px) {
  .table {
    --v-table-row-height: 28px;
  }

  .action {
    min-height: 128px;
  }
}

@media (min-width: 1145px) {
  .players th:first-child {
    width: 200px;
  }
}

@media (min-width: 840px) {
  .table {
    --v-table-header-height: 32px;
    --v-table-row-height: 32px;
  }
}
</style>
