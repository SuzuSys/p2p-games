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
      <v-container class="ma-0 py-5" :fluid="true" :height="vMainHeight">
        <chat :height="vMainHeight - 4*5*2" />
      </v-container>
    </v-tabs-window-item>

    <v-tabs-window-item :value="tabs.game">
      <modern-art :height="vMainHeight" />
    </v-tabs-window-item>

    <v-tabs-window-item :value="tabs.rule">
      <rule-book :height="vMainHeight" />
    </v-tabs-window-item>
  </v-tabs-window>

</template>

<script lang="ts" setup>
  import { computed, watch } from 'vue'
  import Chat from '@/components/Chat.vue'
  import FormRoom from '@/components/FormRoom.vue'
  import FormUsername from '@/components/FormUsername.vue'
  import JoinedUser from '@/components/JoinedUser.vue'
  import ModernArt from '@/components/ModernArt.vue'
  import RuleBook from '@/components/RuleBook.vue'
  import { tabs, useAppStore } from '@/stores/app'
  import { useChatStore } from '@/stores/chat'
  import { useModernArtStore } from '@/stores/modernArt'
  import { useWindowSize } from '@/stores/windowsize'
  const windowSize = useWindowSize()

  const store = useAppStore()
  // 別のタブを開いている間もゲームとチャットの同期と通知を続けるため、ここで有効にする
  useModernArtStore()
  useChatStore()

  const vMainHeight = computed(
    () => windowSize.value.height - windowSize.value.headerHeight,
  )
</script>
