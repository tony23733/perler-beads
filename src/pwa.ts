// Service Worker 注册与更新检查。
//
// 设计取舍（为省 Cloudflare 免费额度 + 不打断用户作图）：
// - 用 prompt 模式：发现新版本只弹提示，用户点「刷新」才切换，绝不自动 reload
//   （本应用的图片/参数/编辑历史都在内存里，自动刷新会直接丢掉）。
// - 更新检查不轮询：只在页面回到前台（visibilitychange）时检查，且 12 小时内最多一次。
//   每次检查只是拉取一次 sw.js（约 2KB，未变更时 Cloudflare 还会直接 304），成本可忽略。

import { ref } from 'vue'

/** 新版本已就绪，等待用户点「刷新」 */
export const needRefresh = ref(false)
/** 首次缓存完成，离线可用 */
export const offlineReady = ref(false)

/** 两次更新检查的最小间隔：12 小时 */
const CHECK_INTERVAL = 12 * 60 * 60 * 1000

let updateSW: ((reloadPage?: boolean) => Promise<void>) | null = null
let lastCheckAt = 0

/** 立即应用新版本并刷新页面（会丢失未保存的内存状态，只由用户点击触发） */
export async function applyUpdate(): Promise<void> {
  needRefresh.value = false
  await updateSW?.(true)
}

/** 手动检查一次更新（页脚版本号可点击），忽略 12 小时节流 */
export async function checkForUpdate(): Promise<boolean> {
  const reg = await navigator.serviceWorker?.getRegistration()
  if (!reg) return false
  lastCheckAt = Date.now()
  try {
    await reg.update()
  } catch {
    return false
  }
  return true
}

export async function setupPWA(): Promise<void> {
  if (!('serviceWorker' in navigator)) return

  // 动态导入：单元测试环境下没有 vite-plugin-pwa 的虚拟模块，静态 import 会让
  // 所有 import App.vue 的测试在加载期就报错。
  const { registerSW } = await import('virtual:pwa-register')

  updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      needRefresh.value = true
    },
    onOfflineReady() {
      offlineReady.value = true
    },
    onRegisteredSW(_url, registration) {
      if (!registration) return
      lastCheckAt = Date.now()
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return
        if (Date.now() - lastCheckAt < CHECK_INTERVAL) return
        lastCheckAt = Date.now()
        // 失败（离线/被墙）静默忽略，下次回前台再试
        registration.update().catch(() => {})
      })
    },
    onRegisterError(error) {
      console.warn('[pwa] Service Worker 注册失败', error)
    },
  })
}
