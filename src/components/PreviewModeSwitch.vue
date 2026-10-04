<script setup lang="ts">
import type { PreviewMode } from '../types'

defineProps<{ modelValue: PreviewMode }>()
const emit = defineEmits<{ 'update:modelValue': [value: PreviewMode] }>()

const OPTIONS: Array<{ value: PreviewMode; label: string; title: string }> = [
  { value: 'sticky', label: '吸顶', title: '预览固定在屏幕顶部' },
  { value: 'float', label: '小窗', title: '预览悬浮在屏幕底部' },
  { value: 'off', label: '关闭', title: '不固定预览，随页面滚动' },
]
</script>

<template>
  <div class="flex shrink-0 gap-0.5 rounded-lg bg-slate-200 p-0.5">
    <button
      v-for="opt in OPTIONS"
      :key="opt.value"
      type="button"
      class="rounded-md px-2 py-1 text-[11px] font-medium transition"
      :class="
        modelValue === opt.value ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-500'
      "
      :title="opt.title"
      @click="emit('update:modelValue', opt.value)"
    >
      {{ opt.label }}
    </button>
  </div>
</template>
