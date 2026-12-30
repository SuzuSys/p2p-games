<template>
  <v-row class="justify-first" no-gutters>
    <v-col class="mb-1" cols="auto">
      <v-chip
        density="compact"
        variant="outlined"
      >
        {{ name }}<span v-if="tag" class="ml-1 font-mono text-medium-emphasis">{{ tag }}</span>
      </v-chip>
    </v-col>

    <v-col class="content-center ml-2 mb-1" cols="auto">
      {{ message }}
    </v-col>
  </v-row>
</template>

<script setup lang="ts">
  defineProps<{
    name: string
    /** 同じ名前の別人と区別するための印 */
    tag: string | null
    message: string
  }>()

</script>
