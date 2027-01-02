<template>
  <v-card v-if="store.lobby" data-testid="lobby" rounded="lg" variant="outlined">
    <v-card-item>
      <v-card-title>New game</v-card-title>
    </v-card-item>

    <v-card-text class="space-y-2">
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
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import { MAX_PLAYERS, MIN_PLAYERS } from '@/games/modernArt/session'
  import { useModernArtStore } from '@/stores/modernArt'

  const store = useModernArtStore()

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
