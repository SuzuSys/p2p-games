<template>
  <v-chip
    class="art-card"
    :color="ARTIST_COLORS[info.artist]"
    label
    :size="size"
    variant="tonal"
  >
    <auction-icon class="mr-1" :kind="info.kind" />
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

<style scoped>
.art-card {
  padding-inline: 8px;
}

@media (max-width: 599px) {
  .art-card {
    height: 30px;
    padding-inline: 6px;
  }
}
</style>
