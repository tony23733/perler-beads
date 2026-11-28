<!-- 新版本提示条：固定在底部，不遮挡作图区域，可「稍后」关掉 -->
<script setup lang="ts">
import { applyUpdate, needRefresh } from '../pwa'

const dismissed = defineModel<boolean>('dismissed', { default: false })
</script>

<template>
  <div
    v-if="needRefresh && !dismissed"
    class="fixed inset-x-3 top-3 z-50 mx-auto flex max-w-md items-center gap-3 rounded-xl border border-indigo-200 bg-white/95 px-3 py-2 text-xs shadow-lg backdrop-blur"
    role="status"
  >
    <span class="flex-1 text-slate-600">有新版本可用</span>
    <button
      type="button"
      class="rounded-lg px-2 py-1 text-slate-400 transition hover:text-slate-600"
      @click="dismissed = true"
    >
      稍后
    </button>
    <button
      type="button"
      class="rounded-lg bg-indigo-600 px-3 py-1 font-medium text-white transition hover:bg-indigo-500"
      @click="applyUpdate"
    >
      刷新
    </button>
  </div>
</template>
