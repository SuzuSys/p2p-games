<template>
  <section aria-label="Log" class="flex flex-col" data-testid="log">
    <h2 class="flex-none font-bold">Log</h2>

    <div class="flex-1 min-h-0 overflow-y-auto text-sm" tabindex="0">
      <div v-for="item in items" :key="item.index" class="py-1 wrap-anywhere">
        <span class="font-bold">{{ view.players[item.seat]!.name }}</span> {{ item.text }}
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
  import type { GameView } from '@/games/modernArt/session'
  import { computed } from 'vue'
  import { describeHistory } from '@/games/modernArt/labels'

  const { view } = defineProps<{ view: GameView }>()

  /** 新しい順。index は追加されても変わらない */
  const items = computed(() => view.history
    .map((item, index) => ({ index, seat: item.seat, text: describeHistory(item) }))
    .toReversed())
</script>
