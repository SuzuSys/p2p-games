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

    <v-alert v-if="store.error || profiles.error" :text="store.error || profiles.error" type="warning" variant="tonal" />

    <modern-art-board v-if="store.current" :key="store.current.id" :view="store.current" />

    <v-card v-if="store.lobby" data-testid="lobby" rounded="lg" variant="outlined">
      <v-card-item>
        <v-card-title>Modern Art</v-card-title>
      </v-card-item>

      <v-card-text class="space-y-4">
        <div v-for="group in groups" :key="group.title" class="flex flex-wrap gap-2 items-center">
          <span>{{ group.title }}:</span>

          <v-chip
            v-for="person in group.people"
            :key="person.key"
            :color="group.color"
            :prepend-icon="group.icon"
            variant="outlined"
          >
            {{ person.name }}<template v-if="person.me"> (you)</template>
          </v-chip>

          <span v-if="group.people.length === 0">none</span>
        </div>

        <v-alert
          v-if="store.lobby.rejected && store.lobby.full"
          text="Someone else took the last seat, so you are not a player. You can spectate."
          type="warning"
          variant="tonal"
        />

        <div class="flex flex-wrap gap-2 items-center">
          <template v-if="store.lobby.choice === 'none'">
            <v-btn color="primary" :disabled="!store.canPlay" variant="outlined" @click="store.choose('player')">
              Play
            </v-btn>

            <v-btn :disabled="store.busy" variant="outlined" @click="store.choose('spectator')">Spectate</v-btn>
            <span v-if="store.lobby.full">The game is full.</span>
          </template>

          <template v-else>
            <v-btn
              v-if="store.lobby.choice === 'player'"
              color="primary"
              :disabled="!store.canStart"
              variant="outlined"
              @click="store.startGame"
            >
              Start
            </v-btn>

            <v-btn :disabled="store.busy" variant="text" @click="store.choose('none')">Cancel game</v-btn>
            <span>{{ store.startBlocker || (store.lobby.choice === 'spectator' ? 'Waiting for a player to start.' : '') }}</span>
          </template>
        </div>
      </v-card-text>
    </v-card>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import { MAX_PLAYERS, MIN_PLAYERS } from '@/games/modernArt/session'
  import { useAppStore } from '@/stores/app'
  import { useModernArtStore } from '@/stores/modernArt'
  import { useProfileStore } from '@/stores/profile'
  import ModernArtBoard from './ModernArtBoard.vue'

  const app = useAppStore()
  const store = useModernArtStore()
  const profiles = useProfileStore()

  const groups = computed(() => {
    const { players = [], spectators = [], undecided = [] } = store.lobby ?? {}
    return [
      { title: `Players (${MIN_PLAYERS}-${MAX_PLAYERS})`, people: players, color: 'success', icon: 'mdi-check' },
      { title: 'Spectators', people: spectators, color: 'info', icon: 'mdi-eye' },
      ...undecided.length > 0
        ? [{ title: 'Choosing', people: undecided, color: undefined, icon: 'mdi-timer-sand' }]
        : [],
    ]
  })
</script>
