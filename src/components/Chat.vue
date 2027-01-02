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
          {{ t('chat.incomplete') }}
        </div>
      </v-container>

      <v-container class="px-0 pb-0">
        <form @submit.prevent="submit">
          <v-text-field
            v-model="message.value.value"
            :counter="MESSAGE_MAX"
            density="compact"
            :disabled="!chat.ready"
            :error-messages="message.errorMessage.value || sendErrorText || profiles.error"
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
  import { computed, shallowRef } from 'vue'
  import z from 'zod'
  import { MESSAGE_MAX } from '@/chat/messages'
  import { t } from '@/plugins/i18n'
  import { useChatStore } from '@/stores/chat'
  import { useProfileStore } from '@/stores/profile'
  import { describeError } from '@/utils/describeError'
  import OneMessage from './OneMessage.vue'

  interface Props {
    height: number
  }
  const props = defineProps<Props>()

  const chat = useChatStore()
  const profiles = useProfileStore()

  const sendError = shallowRef<unknown>()
  const sendErrorText = computed(() => sendError.value === undefined ? '' : t('error.notSent', { reason: describeError(sendError.value) }))

  const { meta, isSubmitting, handleSubmit, resetForm } = useForm({
    validationSchema: computed(() => toTypedSchema(z.object({
      message: z.string().trim().min(1, t('form.required')).max(MESSAGE_MAX, t('form.messageMax', { max: MESSAGE_MAX })),
    }))),
  })

  const message = useField('message')

  const submit = handleSubmit(async values => {
    sendError.value = undefined
    try {
      await chat.send(values.message)
    } catch (error) {
      // 入力は残し、もう一度送れるようにする
      sendError.value = error
      return
    }
    resetForm()
  })

</script>
