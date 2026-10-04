<script setup lang="ts">
defineProps<{
  title: string
  open: boolean
}>()

const emit = defineEmits<{ toggle: [] }>()
</script>

<template>
  <div class="overflow-hidden rounded-xl border border-slate-200 bg-white">
    <button
      type="button"
      class="flex w-full items-center justify-between px-3 py-2.5 text-left"
      @click="emit('toggle')"
    >
      <span class="text-sm font-semibold text-slate-700">{{ title }}</span>
      <svg
        class="h-4 w-4 shrink-0 text-slate-400 transition-transform"
        :class="open ? 'rotate-180' : ''"
        viewBox="0 0 20 20"
        fill="currentColor"
        aria-hidden="true"
      >
        <path
          fill-rule="evenodd"
          d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.17l3.71-3.94a.75.75 0 1 1 1.08 1.04l-4.25 4.5a.75.75 0 0 1-1.08 0l-4.25-4.5a.75.75 0 0 1 .02-1.06Z"
          clip-rule="evenodd"
        />
      </svg>
    </button>
    <div v-show="open" class="border-t border-slate-100 px-3 pb-4 pt-3">
      <slot />
    </div>
  </div>
</template>
