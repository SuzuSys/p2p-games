<template>
  <v-tabs-window v-model="store.tab">
    <v-tabs-window-item :value="tabs.home">
      <v-container class="overflow-y-auto ma-0" :fluid="true" :height="vMainHeight">
        <form-username />
        <form-room v-if="!!store.username" />
        <joined-user v-if="!!store.room" />
      </v-container>

    </v-tabs-window-item>

    <v-tabs-window-item :value="tabs.chat">
      <v-container class="ma-0" :fluid="true" :height="vMainHeight">
        <chat />
      </v-container>
    </v-tabs-window-item>
  </v-tabs-window>

</template>

<script lang="ts" setup>
  import { computed, watch } from 'vue'
  import Chat from '@/components/Chat.vue'
  import FormRoom from '@/components/FormRoom.vue'
  import FormUsername from '@/components/FormUsername.vue'
  import JoinedUser from '@/components/JoinedUser.vue'
  import { tabs, useAppStore } from '@/stores/app'
  import { useWindowSize } from '@/stores/windowsize'
  const windowSize = useWindowSize()

  const store = useAppStore()

  const vMainHeight = computed(
    () => windowSize.value.height - windowSize.value.headerHeight,
  )
</script>
