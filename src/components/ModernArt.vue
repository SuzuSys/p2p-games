<template>
  <div class="layout" :class="{ 'with-log': showLog }" data-testid="modern-art" :style="{ height: `${height}px` }">
    <div class="main space-y-2">
      <v-alert v-if="!app.room" text="Join a room on the Home tab to play." type="info" variant="tonal" />

      <v-alert v-if="store.alerts.length > 0" title="The game is paused" type="error" variant="tonal">
        <ul>
          <li v-for="text in store.alerts" :key="text">{{ text }}</li>
        </ul>

        <p class="mt-2">Talk with the other players before you continue.</p>

        <v-btn class="mt-2" variant="outlined" @click="store.dismissAlerts">OK, continue</v-btn>
      </v-alert>

      <v-alert v-if="store.error || profiles.error" :text="store.error || profiles.error" type="warning" variant="tonal" />

      <modern-art-board v-if="store.current" :key="store.current.id" :view="store.current">
        <modern-art-lobby />
      </modern-art-board>

      <modern-art-lobby v-else class="mx-auto my-3" style="max-width: 640px" />
    </div>

    <game-log v-if="showLog" class="log" :view="store.current!" />
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import { useAppStore } from '@/stores/app'
  import { useModernArtStore } from '@/stores/modernArt'
  import { useProfileStore } from '@/stores/profile'
  import GameLog from './GameLog.vue'
  import ModernArtBoard from './ModernArtBoard.vue'
  import ModernArtLobby from './ModernArtLobby.vue'

  const { height } = defineProps<{ height: number }>()

  const app = useAppStore()
  const store = useModernArtStore()
  const profiles = useProfileStore()

  const showLog = computed(() => !!store.current && store.current.status !== 'preparing')
</script>

<style scoped>
.layout {
  overflow-y: auto;
  padding: 8px 12px;
}

/* ログが下にあることが分かるよう、見出しの分だけ画面の下端に残す */
.with-log .main {
  min-height: calc(100% - 24px);
}

.log {
  height: 80%;
}

@media (min-width: 840px) {
  .layout {
    padding: 12px 24px;
  }

  .with-log {
    display: grid;
    grid-template-rows: 100%;
    grid-template-columns: minmax(0, 1fr) 280px;
    gap: 24px;
    max-width: 1400px;
    margin: 0 auto;
    overflow: hidden;
  }

  .with-log .main {
    min-height: 0;
    overflow-y: auto;
  }

  .log {
    height: 100%;
    padding-left: 16px;
    border-left: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  }
}
</style>
