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
          v-for="msg in chat.view.messages"
          :key="msg.hash"
          :message="msg.message"
          :name="msg.name"
          :tag="msg.tag"
        />

        <div v-if="chat.view.incomplete" class="text-medium-emphasis">
          Some earlier messages have not arrived yet.
        </div>
      </v-container>

      <v-container class="px-0 pb-0">
        <form @submit.prevent="submit">
          <v-text-field
            v-model="message.value.value"
            :counter="MESSAGE_MAX"
            density="compact"
            :disabled="!chat.ready"
            :error-messages="message.errorMessage.value || sendError || profiles.error"
            hide-details="auto"
            label="Message"
            variant="outlined"
          >
            <template #append>
              <v-btn
                color="primary"
                :disabled="!chat.ready || !meta.valid || isSubmitting"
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
  import { ref } from 'vue'
  import z from 'zod'
  import { MESSAGE_MAX } from '@/chat/messages'
  import { useChatStore } from '@/stores/chat'
  import { useProfileStore } from '@/stores/profile'
  import OneMessage from './OneMessage.vue'

  interface Props {
    height: number
  }
  const props = defineProps<Props>()

  const chat = useChatStore()
  const profiles = useProfileStore()

  const sendError = ref('')

  const { meta, isSubmitting, handleSubmit, resetForm } = useForm({
    validationSchema: toTypedSchema(z.object({
      message: z.string().trim().min(1, 'Required.').max(MESSAGE_MAX, `Messages must be at most ${MESSAGE_MAX} characters.`),
    })),
  })

  const message = useField('message')

  const submit = handleSubmit(async values => {
    sendError.value = ''
    try {
      await chat.send(values.message)
    } catch (error) {
      // 入力は残し、もう一度送れるようにする
      sendError.value = `Not sent. ${error instanceof Error ? error.message : String(error)}`
      return
    }
    resetForm()
  })

</script>
