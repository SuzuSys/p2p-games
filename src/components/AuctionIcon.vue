<template>
  <span
    :aria-label="KIND_NAMES[kind]"
    class="auction-icon"
    role="img"
    :style="{ maskImage: `url(&quot;${ICONS[kind]}&quot;)` }"
    :title="KIND_NAMES[kind]"
  />
</template>

<script setup lang="ts">
  import type { AuctionKind } from '@/games/modernArt/cards'
  import double from '@/assets/auction/double.svg'
  import fixedPrice from '@/assets/auction/fixedPrice.svg'
  import onceAround from '@/assets/auction/onceAround.svg'
  import open from '@/assets/auction/open.svg'
  import sealed from '@/assets/auction/sealed.svg'
  import { KIND_NAMES } from '@/games/modernArt/labels'

  const ICONS: Record<AuctionKind, string> = { open, onceAround, sealed, fixedPrice, double }

  const { kind } = defineProps<{ kind: AuctionKind }>()
</script>

<style scoped>
/* SVG の形で型抜きし、周りの文字と同じ色で塗る */
.auction-icon {
  display: inline-block;
  flex: none;
  width: 1.2em;
  height: 1.2em;
  background-color: currentColor;
  mask: center / contain no-repeat;
  /* 無効なボタンの中でも、方式の名前を表示できるようにする */
  pointer-events: auto;
}
</style>
