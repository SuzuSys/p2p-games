<template>
  <v-card
    class="mx-auto"
    :height="props.height"
    max-width="640"
    rounded="lg"
    variant="outlined"
  >
    <v-card-text>
      <v-container class="overflow-y-auto px-0 overflow-x-hidden" :height="props.height - 100">
        <one-message
          v-for="msg in store.room?.store.chats"
          :key="String(msg.from) + msg.message"
          :from="msg.from"
          :message="msg.message"
        />
      </v-container>

      <v-container class="px-0 pb-0">
        <form @submit.prevent="submit">
          <v-text-field
            v-model="message.value.value"
            :counter="MESSAGE_MAX"
            density="compact"
            :disabled="!store.room"
            :error-messages="message.errorMessage.value"
            hide-details="auto"
            label="Message"
            variant="outlined"
          >
            <template #append>
              <v-btn
                color="primary"
                :disabled="!store.room || !meta.valid || isSubmitting"
                min-height="40"
                type="submit"
                variant="outlined"
              >
                Send
              </v-btn>
            </template>
          </v-text-field>
        </form>
      </v-container>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
  import { toTypedSchema } from '@vee-validate/zod'
  import { useField, useForm } from 'vee-validate'
  import z from 'zod'
  import { useAppStore } from '@/stores/app'
  import OneMessage from './OneMessage.vue'

  interface Props {
    height: number
  }
  const props = defineProps<Props>()

  const store = useAppStore()

  const MESSAGE_MAX = 4000

  const { meta, isSubmitting, handleSubmit, resetForm } = useForm({
    validationSchema: toTypedSchema(z.object({
      message: z.string().trim().min(1, 'Required.').max(MESSAGE_MAX, `Messages must be at most ${MESSAGE_MAX} characters.`),
    })),
  })

  const message = useField('message')

  const submit = handleSubmit(values => {
    store.sendMessage(values.message)
    resetForm()
  })

</script>
