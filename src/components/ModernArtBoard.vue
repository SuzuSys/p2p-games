<template>
  <v-card rounded="lg" variant="outlined">
    <v-card-item>
      <v-card-title>
        Modern Art<template v-if="view.status !== 'preparing'">: round {{ state.round }} / {{ ROUNDS }}</template>
        <v-chip v-if="store.mySeat === -1" prepend-icon="mdi-eye" size="small" variant="tonal">Spectating</v-chip>
      </v-card-title>

      <template #append>
        <cancel-game v-if="!over && store.mySeat !== -1" :id="view.id" />
        <v-btn v-if="over" size="small" variant="text" @click="store.closeEnded">Close</v-btn>
      </template>
    </v-card-item>

    <v-card-text class="space-y-4">
      <v-alert
        v-if="store.missing.length > 0"
        :text="`Waiting for ${store.missing.map(player => player.name).join(', ')} to reconnect.`"
        type="warning"
        variant="tonal"
      />

      <v-alert
        v-if="view.status === 'broken'"
        :text="`This game cannot continue. ${view.violation}`"
        type="error"
        variant="tonal"
      />

      <v-alert
        v-if="view.canceledBy !== null"
        :text="`Canceled by ${nameOf(view.canceledBy)}`"
        type="warning"
        variant="tonal"
      />

      <v-alert
        v-if="phase.type === 'finished'"
        :text="`Winner: ${phase.winners.map(seat => nameOf(seat)).join(', ')}`"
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

      <v-table v-if="started" density="compact">
        <thead>
          <tr>
            <th>Player</th>
            <th>Money</th>
            <th>Hand</th>
            <th>Bought this round</th>
          </tr>
        </thead>

        <tbody>
          <tr v-for="(player, seat) in view.players" :key="player.key">
            <td>
              <v-icon v-if="waiting.includes(seat)" icon="mdi-timer-sand" size="small" />
              {{ player.name }}<template v-if="seat === store.mySeat"> (you)</template>
            </td>

            <td>{{ seat === store.mySeat || view.status === 'finished' ? state.money[seat] : '?' }}</td>
            <td>{{ state.hands[seat]!.length }}</td>

            <td>
              <v-chip
                v-for="card in state.collections[seat]"
                :key="card"
                class="mr-1"
                :color="ARTIST_COLORS[CARDS[card]!.artist]"
                size="small"
                variant="tonal"
              >
                {{ ARTIST_NAMES[CARDS[card]!.artist] }}
              </v-chip>
            </td>
          </tr>
        </tbody>
      </v-table>

      <v-table v-if="started" density="compact">
        <thead>
          <tr>
            <th>Artist</th>
            <th>Played</th>
            <th v-for="round in ROUNDS" :key="round">R{{ round }}</th>
          </tr>
        </thead>

        <tbody>
          <tr v-for="artist in ARTISTS" :key="artist">
            <td>{{ ARTIST_NAMES[artist] }}</td>
            <td>{{ state.played[artist] }} / {{ ROUND_END_COUNT }}</td>
            <td v-for="round in ROUNDS" :key="round">{{ state.values[round - 1]?.[artist] ?? '' }}</td>
          </tr>
        </tbody>
      </v-table>

      <div v-if="view.status === 'active'" class="space-y-2" data-testid="action">
        <div v-if="lot.length > 0" class="flex flex-wrap gap-2 items-center">
          <span>On sale:</span>
          <art-card v-for="card in lot" :key="card" :card="card" />
        </div>

        <div>{{ message }}</div>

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

      <div v-if="hand.length > 0">
        <div class="mb-2">Your hand ({{ money }} in cash)</div>

        <div class="flex flex-wrap gap-2" data-testid="hand">
          <template v-for="{ slot, card } in hand" :key="slot">
            <v-btn
              v-if="card !== undefined"
              class="px-1 text-none"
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

      <div class="text-caption">
        <div v-for="(item, i) in recent" :key="i">{{ nameOf(item.seat) }} {{ describeHistory(item) }}</div>
      </div>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
  import { computed, ref, watch } from 'vue'
  import { ARTISTS, CARDS, ROUND_END_COUNT, ROUNDS } from '@/games/modernArt/cards'
  import { currentOpenBid } from '@/games/modernArt/engine'
  import { ARTIST_COLORS, ARTIST_NAMES, describeHistory } from '@/games/modernArt/labels'
  import { type GameView, isDealing, isOver, waitingSeats } from '@/games/modernArt/session'
  import { useModernArtStore } from '@/stores/modernArt'
  import ArtCard from './ArtCard.vue'
  import CancelGame from './CancelGame.vue'

  const RECENT = 8

  const { view } = defineProps<{ view: GameView }>()

  const store = useModernArtStore()

  const state = computed(() => view.state)
  const phase = computed(() => view.state.phase)
  const waiting = computed(() => waitingSeats(view))
  const money = computed(() => state.value.money[store.mySeat] ?? 0)
  const recent = computed(() => view.history.slice(-RECENT).toReversed())
  const hand = computed(() => store.hand.toSorted((a, b) => (a.card ?? Infinity) - (b.card ?? Infinity)))

  const over = computed(() => isOver(view))
  /** 抽選と配札が終わり、盤面を表示できる */
  const started = computed(() => view.setup.locked.length > 0 && view.status !== 'preparing')

  const preparation = computed(() => {
    const { envelopes, numbers, decks, deals } = view.setup
    const players = view.players.length
    const names = waiting.value.map(seat => nameOf(seat)).join(', ')
    const done = [...envelopes, ...numbers, ...decks, ...(deals[0] ?? []).filter(Boolean)].filter(item => item !== null).length
    const text = numbers.includes(null)
      ? `Drawing lots for the seats: ${names}`
      : (decks.length < players * 2 ? `Shuffling: ${names}` : `Dealing: ${names}`)
    return { text, percent: done / (players * 5) * 100 }
  })

  const verification = computed(() => {
    if (view.status !== 'finished') {
      return
    }
    switch (store.verified.get(view.start)) {
      case 'ok': {
        return { text: 'Deck verified: it was shuffled correctly.', color: 'success', icon: 'mdi-shield-check' }
      }
      case 'failed': {
        return { text: 'The deck was not shuffled correctly.', color: 'error', icon: 'mdi-shield-alert' }
      }
      case 'checking': {
        return { text: 'Verifying the deck...', color: undefined, icon: 'mdi-shield-search' }
      }
      default: {
        const names = view.players.filter((_, seat) => view.setup.secrets[seat] === null).map(player => player.name)
        return { text: `Waiting for ${names.join(', ')} to verify the deck.`, color: undefined, icon: 'mdi-shield-search' }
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

  const message = computed(() => {
    const names = waiting.value.map(seat => nameOf(seat)).join(', ')
    if (isDealing(view)) {
      return `Dealing: ${names}`
    }
    switch (phase.value.type) {
      case 'play': {
        return `${names}: choose a card to auction.`
      }
      case 'addSecond': {
        return `${names}: add a second card by the same artist, or not.`
      }
      case 'open': {
        const { seat, amount } = currentOpenBid(state.value)!
        return `Open auction by ${nameOf(phase.value.auctioneer)}. Highest bid: ${amount} (${nameOf(seat)}). Waiting for ${names}.`
      }
      case 'onceAround': {
        const { seat, amount } = phase.value.high
        return `Once around by ${nameOf(phase.value.auctioneer)}. Highest bid: ${amount} (${nameOf(seat)}). ${names} to bid.`
      }
      case 'sealed': {
        return `Sealed auction by ${nameOf(phase.value.auctioneer)}. Waiting for ${names}.`
      }
      case 'fixedPrice': {
        return phase.value.price === null
          ? `${names}: set a price.`
          : `Fixed price by ${nameOf(phase.value.auctioneer)}: ${phase.value.price}. ${names} to decide.`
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
