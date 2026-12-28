<template>
  <v-chip :color="ARTIST_COLORS[info.artist]" label :size="size" variant="tonal">
    <span class="font-weight-bold">{{ ARTIST_NAMES[info.artist] }}</span>
    <span class="ml-1">/ {{ KIND_NAMES[info.kind] }}</span>
  </v-chip>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import { CARDS } from '@/games/modernArt/cards'
  import { ARTIST_COLORS, ARTIST_NAMES, KIND_NAMES } from '@/games/modernArt/labels'

  const { card, size = 'default' } = defineProps<{ card: number, size?: string }>()

  const info = computed(() => CARDS[card]!)
</script>
