<template>
  <v-dialog v-model="open" max-width="420">
    <template #activator="{ props: activator }">
      <v-btn v-bind="activator" size="small" variant="text">Cancel game</v-btn>
    </template>

    <v-card
      rounded="lg"
      text="The game ends for everyone, and this cannot be undone. The other players will see that you canceled it."
      title="Cancel this game?"
    >
      <template #actions>
        <v-btn @click="open = false">Keep playing</v-btn>
        <v-btn color="error" :disabled="store.busy" @click="cancel">End game</v-btn>
      </template>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
  import { ref } from 'vue'
  import { useModernArtStore } from '@/stores/modernArt'

  const { id } = defineProps<{ id: string }>()

  const store = useModernArtStore()
  const open = ref(false)

  async function cancel (): Promise<void> {
    open.value = false
    await store.cancelGame(id)
  }
</script>
