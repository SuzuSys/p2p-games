<template>
  <div class="mx-auto my-5 space-y-4" style="max-width: 840px">
    <v-alert v-if="!app.room" text="Join a room on the Home tab to play." type="info" variant="tonal" />

    <v-alert v-if="store.alerts.length > 0" title="The game is paused" type="error" variant="tonal">
      <ul>
        <li v-for="text in store.alerts" :key="text">{{ text }}</li>
      </ul>

      <p class="mt-2">Talk with the other players before you continue.</p>

      <v-btn class="mt-2" variant="outlined" @click="store.dismissAlerts">OK, continue</v-btn>
    </v-alert>

    <v-alert v-if="store.error" :text="store.error" type="warning" variant="tonal" />

    <modern-art-board v-if="store.current" :key="store.current.id" :view="store.current" />

    <v-card v-if="app.room && store.current?.status !== 'active'" rounded="lg" variant="outlined">
      <v-card-item>
        <v-card-title>Modern Art</v-card-title>
      </v-card-item>

      <v-card-text class="space-y-4">
        <div v-for="view in store.invitations" :key="view.id" class="space-y-2">
          <div class="flex flex-wrap gap-2 items-center">
            <span>Waiting for everyone to join:</span>

            <v-chip
              v-for="(player, seat) in view.players"
              :key="player.key"
              :color="view.accepted[seat] ? 'success' : undefined"
              :prepend-icon="view.accepted[seat] ? 'mdi-check' : 'mdi-timer-sand'"
              variant="outlined"
            >
              {{ player.name }}
            </v-chip>
          </div>

          <div class="flex gap-2">
            <v-btn
              v-if="!hasAccepted(view)"
              color="primary"
              :disabled="store.busy"
              variant="outlined"
              @click="store.accept(view.id)"
            >
              Join game
            </v-btn>

            <v-btn variant="text" @click="store.closeGame(view.id)">Hide</v-btn>
          </div>
        </div>

        <div v-for="view in store.resumable" :key="view.id" class="flex flex-wrap gap-2 items-center">
          <span>Unfinished game with {{ view.players.map(player => player.name).join(', ') }}</span>
          <v-btn variant="outlined" @click="store.reopenGame(view.id)">Return</v-btn>
        </div>

        <div class="flex flex-wrap gap-2 items-center">
          <v-btn
            color="primary"
            :disabled="!canStart"
            variant="outlined"
            @click="store.startGame"
          >
            New game
          </v-btn>

          <span>{{ store.candidates.length }} connected ({{ MIN_PLAYERS }}-{{ MAX_PLAYERS }} players needed)</span>
        </div>
      </v-card-text>
    </v-card>
  </div>
</template>

<script setup lang="ts">
  import type { GameView } from '@/games/modernArt/session'
  import { computed } from 'vue'
  import { useAppStore } from '@/stores/app'
  import { MAX_PLAYERS, MIN_PLAYERS, useModernArtStore } from '@/stores/modernArt'
  import ModernArtBoard from './ModernArtBoard.vue'

  const app = useAppStore()
  const store = useModernArtStore()

  const canStart = computed(() =>
    !!store.connection
    && !store.busy
    && store.candidates.length >= MIN_PLAYERS
    && store.candidates.length <= MAX_PLAYERS)

  function hasAccepted (view: GameView): boolean {
    return view.players.some((player, seat) => player.key === store.myKey && view.accepted[seat])
  }
</script>
