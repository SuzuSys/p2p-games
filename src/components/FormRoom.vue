<template>
  <v-card class="mx-auto my-5" max-width="640" rounded="lg" variant="outlined">
    <v-card-text>
      <form @submit.prevent="submit">
        <v-text-field
          v-model="roomId.value.value"
          class="monospace-field"
          :counter="ROOMID_MAX"
          density="compact"
          :disabled="!!store.room"
          :error-messages="roomId.errorMessage.value"
          hide-details="auto"
          label="Room ID"
          variant="outlined"
        />

        <v-text-field
          v-model="password.value.value"
          class="monospace-field"
          :counter="PASSWORD_MAX"
          density="compact"
          :disabled="!!store.room"
          :error-messages="password.errorMessage.value"
          hide-details="auto"
          label="Room key"
          variant="outlined"
        />

        <v-row class="justify-end space-x-4" no-gutters>
          <v-col sm="auto">
            <v-btn
              block
              class="mr-4"
              color="error"
              :disabled="!store.room"
              variant="outlined"
              @click="store.disconnectRoom"
            >
              Disconnect
            </v-btn>
          </v-col>

          <v-col sm="auto">
            <v-btn
              block
              color="primary"
              :disabled="!meta.valid || isSubmitting || !!store.room"
              type="submit"
              variant="outlined"
            >
              Create / Join
            </v-btn>
          </v-col>
        </v-row>
      </form>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
  import { toTypedSchema } from '@vee-validate/zod'
  import { useField, useForm } from 'vee-validate'
  import { computed } from 'vue'
  import { z } from 'zod'
  import { t } from '@/plugins/i18n'
  import { useAppStore } from '@/stores/app'

  const store = useAppStore()

  const ROOMID_MIN = 3
  const ROOMID_MAX = 16
  const PASSWORD_MAX = 32

  const { meta, isSubmitting, handleSubmit } = useForm({
    validationSchema: computed(() => toTypedSchema(z.object({
      roomId: z
        .string()
        .trim()
        .min(ROOMID_MIN, t('form.roomIdMin', { min: ROOMID_MIN }))
        .max(ROOMID_MAX, t('form.roomIdMax', { max: ROOMID_MAX }))
        .regex(
          /^[\w-]+$/,
          t('form.roomIdChars'),
        ),
      password: z
        .string()
        .min(1, t('form.required'))
        .max(PASSWORD_MAX, t('form.passwordMax', { max: PASSWORD_MAX })),
    }))),
  })

  const roomId = useField('roomId')
  const password = useField('password')

  const submit = handleSubmit(values => {
    store.createRoom(values.roomId, values.password)
    store.room?.awareness.setLocalStateField('user', {
      username: store.username,
    })
  })

</script>

<style lang="scss" scoped>
.monospace-field {
  :deep(.v-field__input) {
    font-family: ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', Menlo, monospace;
    font-variant-numeric: tabular-nums;
  }
}
</style>
