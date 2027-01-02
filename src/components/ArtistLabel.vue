<template>
  <span class="artist" :style="{ color: ARTIST_COLORS[artist] }">{{ ARTIST_NAMES[artist] }}</span>
</template>

<script setup lang="ts">
  import type { Artist } from '@/games/modernArt/cards'
  import { ARTIST_COLORS, ARTIST_NAMES } from '@/games/modernArt/labels'

  const { artist } = defineProps<{ artist: Artist }>()
</script>

<style scoped>
/* 獲得数のチップと同じ色にし、角と左端の帯で、押せない見出しだと分かるようにする */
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
</style>
