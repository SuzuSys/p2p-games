<template>
  <v-app>
    <v-app-bar density="compact">
      <v-app-bar-title>P2P Games</v-app-bar-title>

      <template #append>
        <span v-if="store.username" class="flex gap-1 items-center" data-testid="username">
          <v-icon icon="mdi-account" size="small" />
          {{ store.username }}
        </span>

        <v-btn
          aria-label="English / 日本語"
          icon="mdi-translate"
          title="English / 日本語"
          @click="setLocale(currentLocale() === 'ja' ? 'en' : 'ja')"
        />

        <v-btn
          class="m-2"
          icon="mdi-theme-light-dark"
          @click="$vuetify.theme.cycle()"
        />
      </template>

      <template #extension>
        <v-tabs
          v-model="store.tab"
          align-tabs="title"
          class="tabs"
        >
          <v-tab v-for="tab in tabs" :key="tab" :value="tab">{{ tab }}</v-tab>
        </v-tabs>
      </template>
    </v-app-bar>

    <v-main>
      <router-view />
      <v-snackbar-queue v-model="store.snackbars" closable :timeout="3500" />
    </v-main>
  </v-app>
</template>

<script lang="ts" setup>
  import { watchEffect } from 'vue'
  import { currentLocale, setLocale } from '@/plugins/i18n'
  import { tabs, useAppStore } from '@/stores/app'

  const store = useAppStore()

  watchEffect(() => {
    document.documentElement.lang = currentLocale()
  })
</script>

<style lang="sass">
html
  overflow: hidden !important

// 狭い画面でも、すべてのタブが見えるようにする
@media (max-width: 599px)
  .tabs .v-tab.v-tab
    min-width: 0
    margin-inline-start: 0
    padding: 0 14px
</style>
