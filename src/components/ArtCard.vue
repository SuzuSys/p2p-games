<template>
  <v-chip :color="ARTIST_COLORS[info.artist]" label :size="size" variant="tonal">
    <auction-icon class="mr-2" :kind="info.kind" />
    <span class="font-weight-bold">{{ ARTIST_NAMES[info.artist] }}</span>
  </v-chip>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import { CARDS } from '@/games/modernArt/cards'
  import { ARTIST_COLORS, ARTIST_NAMES } from '@/games/modernArt/labels'
  import AuctionIcon from './AuctionIcon.vue'

  const { card, size = 'default' } = defineProps<{ card: number, size?: string }>()

  const info = computed(() => CARDS[card]!)
</script>
