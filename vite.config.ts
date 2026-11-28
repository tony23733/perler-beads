import { execSync } from 'node:child_process'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { pwaManifest } from './pwa.config'

// 构建版本号：git 短哈希 + 提交日期，显示在页脚，方便一眼确认设备上跑的是哪一版。
// Cloudflare 构建环境拿不到 git 时退化为构建时间，不影响构建。
function resolveVersion(): string {
  try {
    const hash = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
    const date = execSync('git show -s --format=%cd --date=short HEAD', {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim()
    if (hash) return `${hash}·${date}`
  } catch {
    /* 没有 git：走下面的时间戳 */
  }
  return new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
}

// 第一阶段：纯本地静态页面，无后端。
// PWA：manifest + Service Worker（离线可用、可添加到主屏幕）。
export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(resolveVersion()),
  },
  plugins: [
    vue(),
    tailwindcss(),
    VitePWA({
      // prompt：新版本只提示、由用户点「刷新」（见 src/pwa.ts）。
      // 不用 autoUpdate —— 本应用状态全在内存里，自动 reload 会丢掉正在编辑的图纸。
      registerType: 'prompt',
      // 由 src/pwa.ts 里 registerSW() 手动注册，才能拿到更新回调与巡检入口
      injectRegister: false,
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: pwaManifest,
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest}'],
        // jsPDF / html2canvas 等懒加载分包较大，放宽上限以便离线也能导出 PDF
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        navigateFallback: 'index.html',
        // 注意：prompt 模式下必须保持 skipWaiting/clientsClaim = false。
        // 否则新 SW 安装时立刻激活、没有 waiting 阶段，workbox-window 就不会触发
        // onNeedRefresh，更新提示永远不出现；同时旧页面还在跑旧 JS，看起来就是“没更新”。
        // 用户点「刷新」时 registerSW 会 postMessage SKIP_WAITING 再重载页面。
      },
      devOptions: { enabled: false },
    }),
  ],
})
