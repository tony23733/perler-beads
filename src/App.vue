<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import ColorStats from './components/ColorStats.vue'
import CollapseSection from './components/CollapseSection.vue'
import EditToolbar from './components/EditToolbar.vue'
import ExportPanel from './components/ExportPanel.vue'
import GridPreview from './components/GridPreview.vue'
import GridSettings from './components/GridSettings.vue'
import ImageUploader from './components/ImageUploader.vue'
import MiniPreview from './components/MiniPreview.vue'
import PaletteSelect from './components/PaletteSelect.vue'
import PreviewModeSwitch from './components/PreviewModeSwitch.vue'
import PixelPreview from './components/PixelPreview.vue'
import ProjectPanel from './components/ProjectPanel.vue'
import SizeSettings from './components/SizeSettings.vue'
import UpdateBanner from './components/UpdateBanner.vue'
import { DEFAULT_GRID_OPTIONS } from './core/grid'
import type { GridRenderOptions } from './core/grid'
import { hasTransparency, loadImageData } from './core/image'
import { pixelate, setSourceImage } from './core/pixelateClient'
import { guessBackgroundFromCorners } from './core/pixelate'
import type { BackgroundMode } from './core/pixelate'
import { downloadBlob } from './core/exporter'
import type { DitherMode, PreviewMode, RGB } from './types'
import { DEFAULT_PALETTE_ID, getPalette, PALETTES } from './data/palettes'
import { newProjectId, normalizeSettings, parseProjectFile, PROJECT_VERSION, serializeProjectFile } from './core/project'
import type { ProjectMeta, ProjectRecord, ProjectSettingsSnapshot } from './core/project'
import { applyEdits, commitStroke, createHistory, deserializeEdits, redo, serializeEdits, undo } from './core/edit'
import type { EditChange, EditStroke, HistoryState } from './core/edit'
import { statsFromCells } from './core/matcher'
import { deleteProject, listProjects, loadProject, saveProject } from './core/projectStore'
import { checkForUpdate, needRefresh } from './pwa'
import type { PixelateResponse } from './workers/pixelate.worker'

/** 构建版本号，见 vite.config.ts 的 __APP_VERSION__ */
const appVersion = __APP_VERSION__
const bannerDismissed = ref(false)
const checkingUpdate = ref(false)
const checkMessage = ref('')

async function onCheckUpdate() {
  if (checkingUpdate.value) return
  checkingUpdate.value = true
  checkMessage.value = ''
  const ok = await checkForUpdate()
  window.setTimeout(() => {
    checkingUpdate.value = false
    if (!ok) checkMessage.value = '检查失败，请检查网络'
    else if (!needRefresh.value) checkMessage.value = '已是最新版本'
  }, 2000)
}

// 手动检查发现新版本后，把被「稍后」关掉的提示条重新打开
watch(needRefresh, (v) => {
  if (v) bannerDismissed.value = false
})

const DEFAULT_LONG_SIDE = 50
const MAX_SIDE = 300

const paletteList = [PALETTES.mard, PALETTES.mard291]

const sourceUrl = ref<string | null>(null)
const sourceName = ref('')
const sourceReady = ref(false)

const targetWidth = ref(DEFAULT_LONG_SIDE)
const targetHeight = ref(DEFAULT_LONG_SIDE)
const locked = ref(true)
const aspect = ref(1)

const paletteId = ref<string>(DEFAULT_PALETTE_ID)
const background = ref<BackgroundMode>('keep')
const removeColor = shallowRef<RGB | null>(null)
const tolerance = ref(30)
const picking = ref(false)
const sourceHasAlpha = ref(false)
const minCoverage = ref(15)
const livePreview = ref(true)
const maxColors = ref(0)
const dither = ref<DitherMode>('none')
const ditherStrength = ref(1)

const COLOR_LIMITS = [8, 12, 16, 20, 24, 32]

const result = shallowRef<PixelateResponse | null>(null)
const busy = ref(false)
const error = ref<string | null>(null)

const sourceFile = shallowRef<Blob | null>(null)
const projects = ref<ProjectMeta[]>([])
const projectBusy = ref(false)
const projectMessage = ref<string | null>(null)
const projectError = ref<string | null>(null)

const viewMode = ref<'pixel' | 'grid'>('pixel')
const gridOptions = ref<GridRenderOptions>({ ...DEFAULT_GRID_OPTIONS })

// ---- 小屏预览方式（吸顶 / 底部小窗 / 关闭），本地记忆 ----
const PREVIEW_MODE_KEY = 'perler:previewMode'
function loadPreviewMode(): PreviewMode {
  try {
    const v = localStorage.getItem(PREVIEW_MODE_KEY)
    if (v === 'sticky' || v === 'float' || v === 'off') return v
  } catch {
    /* localStorage 不可用时忽略 */
  }
  return 'sticky'
}
const previewMode = ref<PreviewMode>(loadPreviewMode())
watch(previewMode, (v) => {
  try {
    localStorage.setItem(PREVIEW_MODE_KEY, v)
  } catch {
    /* ignore */
  }
})

// ---- 设置区折叠（单选展开，便于小屏幕查看预览）----
const openSection = ref<number>(1)
function toggleSection(n: number) {
  openSection.value = openSection.value === n ? 0 : n
}

// ---- 手工编辑 ----
const editMode = ref(false)
const editTool = ref<'paint' | 'eyedropper'>('paint')
const activeColor = ref<string | null>(null)
const history = shallowRef<HistoryState>(createHistory())
const strokeChanges = new Map<number, EditChange>()

/** 叠加手工编辑后的最终网格 */
const gridCells = computed(() =>
  result.value ? applyEdits(result.value.cells, history.value.edits) : [],
)
/** 以最终网格重新统计（不再走颜色匹配） */
const gridStats = computed(() => statsFromCells(gridCells.value))
const canUndo = computed(() => history.value.past.length > 0)
const canRedo = computed(() => history.value.future.length > 0)
const editCount = computed(() => history.value.edits.size)

const palette = computed(() => getPalette(paletteId.value))
const hasSource = computed(() => sourceUrl.value !== null)

const toHex = (rgb: RGB) =>
  '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()
const removeColorHex = computed(() => (removeColor.value ? toHex(removeColor.value) : null))
const removeColorText = computed(() =>
  removeColor.value ? `${toHex(removeColor.value)}（${removeColor.value.join(', ')}）` : '未选择',
)

const clampSide = (v: number) => Math.max(1, Math.min(MAX_SIDE, Math.round(v)))

let running = false
let queued = false
let disposed = false
let timer: ReturnType<typeof setTimeout> | undefined

/**
 * 执行一次像素化。
 * 如果已有任务在跑，不并发发出，而是标记 queued；当前任务结束时会用**最新**参数再跑一次。
 * 这样拖动滑块时始终只保留最新一次计算，不会堆积请求。
 */
async function run() {
  if (disposed || !sourceReady.value) return
  if (running) {
    queued = true
    return
  }
  running = true
  busy.value = true
  error.value = null
  try {
    const res = await pixelate({
      targetWidth: targetWidth.value,
      targetHeight: targetHeight.value,
      background: background.value,
      removeColor: removeColor.value ? [...removeColor.value] : undefined,
      tolerance: tolerance.value,
      minCoverage: minCoverage.value / 100,
      maxColors: maxColors.value || undefined,
      dither: dither.value,
      ditherStrength: ditherStrength.value,
      palette: palette.value,
    })
    const previous = result.value
    result.value = res
    // 网格尺寸变化（换图/改尺寸）后，旧的格点编辑不再对应，清空历史
    if (!previous || previous.width !== res.width || previous.height !== res.height) {
      history.value = createHistory()
      strokeChanges.clear()
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    running = false
    if (queued && !disposed) {
      queued = false
      void run()
    } else {
      busy.value = false
    }
  }
}

/** 结构性改动（尺寸/色卡/模式等）：稍作防抖，避免连续触发 */
function scheduleRun() {
  clearTimeout(timer)
  timer = setTimeout(run, 120)
}

/** 实时控件（容差/边缘阈值/抖动强度）：立即请求，由 run() 内部合并 */
function requestRun() {
  clearTimeout(timer)
  void run()
}

/** 实时控件变化：开启实时预览时立即跑，否则退回防抖 */
function onLiveChange() {
  if (livePreview.value) requestRun()
  else scheduleRun()
}

async function onSelectFile(file: File) {
  error.value = null
  if (sourceUrl.value) URL.revokeObjectURL(sourceUrl.value)
  sourceFile.value = file
  sourceUrl.value = URL.createObjectURL(file)
  sourceName.value = file.name
  sourceReady.value = false
  result.value = null
  try {
    const imageData = await loadImageData(file)
    aspect.value = imageData.width / imageData.height
    sourceHasAlpha.value = hasTransparency(imageData)

    // 默认让长边 = 50 颗，保持比例
    if (imageData.width >= imageData.height) {
      targetWidth.value = DEFAULT_LONG_SIDE
      targetHeight.value = clampSide((DEFAULT_LONG_SIDE * imageData.height) / imageData.width)
    } else {
      targetHeight.value = DEFAULT_LONG_SIDE
      targetWidth.value = clampSide((DEFAULT_LONG_SIDE * imageData.width) / imageData.height)
    }

    await setSourceImage(imageData)
    sourceReady.value = true
    await run()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}

function onWidth(value: number) {
  targetWidth.value = value
  if (locked.value && aspect.value > 0) targetHeight.value = clampSide(value / aspect.value)
}

function onHeight(value: number) {
  targetHeight.value = value
  if (locked.value && aspect.value > 0) targetWidth.value = clampSide(value * aspect.value)
}

function onPick(color: RGB) {
  removeColor.value = color
  picking.value = false
}

function autoPickBackground() {
  const res = result.value
  if (!res) return
  const color = guessBackgroundFromCorners(res.samples, res.width, res.height)
  if (color) {
    removeColor.value = color
    picking.value = false
  }
}

// ---- 工程保存 / 加载 ----

function defaultSettings(): ProjectSettingsSnapshot {
  return {
    targetWidth: DEFAULT_LONG_SIDE,
    targetHeight: DEFAULT_LONG_SIDE,
    locked: true,
    paletteId: DEFAULT_PALETTE_ID,
    background: 'keep',
    removeColor: null,
    tolerance: 30,
    minCoverage: 15,
    maxColors: 0,
    dither: 'none',
    ditherStrength: 1,
    gridOptions: { ...DEFAULT_GRID_OPTIONS },
  }
}

function collectSettings(): ProjectSettingsSnapshot {
  return {
    targetWidth: targetWidth.value,
    targetHeight: targetHeight.value,
    locked: locked.value,
    paletteId: paletteId.value,
    background: background.value,
    removeColor: removeColor.value ? ([...removeColor.value] as RGB) : null,
    tolerance: tolerance.value,
    minCoverage: minCoverage.value,
    maxColors: maxColors.value,
    dither: dither.value,
    ditherStrength: ditherStrength.value,
    gridOptions: { ...gridOptions.value },
  }
}

function applySettings(s: ProjectSettingsSnapshot) {
  targetWidth.value = s.targetWidth
  targetHeight.value = s.targetHeight
  locked.value = s.locked
  paletteId.value = s.paletteId
  background.value = s.background
  removeColor.value = s.removeColor ? ([...s.removeColor] as RGB) : null
  tolerance.value = s.tolerance
  minCoverage.value = s.minCoverage
  maxColors.value = s.maxColors
  dither.value = s.dither
  ditherStrength.value = s.ditherStrength
  gridOptions.value = { ...s.gridOptions }
}

async function refreshProjects() {
  try {
    projects.value = await listProjects()
  } catch (e) {
    projectError.value = e instanceof Error ? e.message : String(e)
  }
}

async function onSaveProject(name: string) {
  const file = sourceFile.value
  if (!file) return
  projectBusy.value = true
  projectError.value = null
  projectMessage.value = null
  try {
    const now = Date.now()
    const existing = name ? projects.value.find((p) => p.name === name) : undefined
    const record: ProjectRecord = {
      version: PROJECT_VERSION,
      id: existing?.id ?? newProjectId(),
      name: name || sourceName.value || `工程 ${new Date(now).toLocaleString()}`,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      sourceName: sourceName.value,
      source: file,
      settings: collectSettings(),
      edits: serializeEdits(history.value.edits),
    }
    await saveProject(record)
    await refreshProjects()
    projectMessage.value = `已保存「${record.name}」`
  } catch (e) {
    projectError.value = e instanceof Error ? e.message : String(e)
  } finally {
    projectBusy.value = false
  }
}

async function onLoadProject(id: string) {
  projectBusy.value = true
  projectError.value = null
  projectMessage.value = null
  try {
    const record = await loadProject(id)
    if (!record) throw new Error('工程不存在或已删除')
    await loadRecordIntoApp(record)
    projectMessage.value = `已加载「${record.name}」`
  } catch (e) {
    projectError.value = e instanceof Error ? e.message : String(e)
  } finally {
    projectBusy.value = false
  }
}

/** 把一条工程记录恢复到界面（源图 + 设置 + 重算） */
async function loadRecordIntoApp(record: ProjectRecord) {
  const imageData = await loadImageData(record.source)
  aspect.value = imageData.width / imageData.height
  sourceHasAlpha.value = hasTransparency(imageData)
  if (sourceUrl.value) URL.revokeObjectURL(sourceUrl.value)
  sourceUrl.value = URL.createObjectURL(record.source)
  sourceName.value = record.sourceName
  sourceFile.value = record.source
  sourceReady.value = false
  result.value = null
  applySettings(normalizeSettings(record.settings, defaultSettings()))
  await setSourceImage(imageData)
  sourceReady.value = true
  await run()
  // run() 可能因尺寸变化清空历史，所以恢复编辑要放在其后
  history.value = { edits: deserializeEdits(record.edits ?? []), past: [], future: [] }
}

async function onExportProjectFile() {
  const file = sourceFile.value
  if (!file) return
  projectBusy.value = true
  projectError.value = null
  projectMessage.value = null
  try {
    const now = Date.now()
    const base = sourceName.value.replace(/\.[^./\\]+$/, '') || 'perler-project'
    const record: ProjectRecord = {
      version: PROJECT_VERSION,
      id: newProjectId(),
      name: base,
      createdAt: now,
      updatedAt: now,
      sourceName: sourceName.value,
      source: file,
      settings: collectSettings(),
      edits: serializeEdits(history.value.edits),
    }
    const text = await serializeProjectFile(record)
    downloadBlob(new Blob([text], { type: 'application/json' }), `${base}.perler.json`)
    projectMessage.value = '已导出工程文件（可放到任意文件夹）'
  } catch (e) {
    projectError.value = e instanceof Error ? e.message : String(e)
  } finally {
    projectBusy.value = false
  }
}

async function onImportProjectFile(file: File) {
  projectBusy.value = true
  projectError.value = null
  projectMessage.value = null
  try {
    const parsed = parseProjectFile(await file.text(), defaultSettings())
    const record: ProjectRecord = {
      version: parsed.version,
      id: newProjectId(),
      name: parsed.name,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      sourceName: parsed.sourceName,
      source: parsed.source,
      settings: parsed.settings,
      edits: parsed.edits,
    }
    await loadRecordIntoApp(record)
    // 顺便存入 IndexedDB，下次可直接从列表加载
    await saveProject(record)
    await refreshProjects()
    projectMessage.value = `已导入「${record.name}」`
  } catch (e) {
    projectError.value = e instanceof Error ? e.message : String(e)
  } finally {
    projectBusy.value = false
  }
}

async function onDeleteProject(id: string) {
  projectBusy.value = true
  projectError.value = null
  projectMessage.value = null
  try {
    await deleteProject(id)
    await refreshProjects()
    projectMessage.value = '已删除工程'
  } catch (e) {
    projectError.value = e instanceof Error ? e.message : String(e)
  } finally {
    projectBusy.value = false
  }
}

function onCellPaint(index: number) {
  const res = result.value
  if (!res || index < 0 || index >= res.cells.length) return
  const before = history.value.edits.get(index)
  const after: string | null = activeColor.value
  // 无变化则跳过（before === undefined 表示之前用的是计算值）
  if (before === after) return
  if (before === undefined && after === res.cells[index]) return

  const existing = strokeChanges.get(index)
  if (existing) existing.after = after
  else strokeChanges.set(index, { index, before, after })

  const next = new Map(history.value.edits)
  next.set(index, after)
  history.value = { ...history.value, edits: next }
}

function onPaintEnd() {
  if (strokeChanges.size === 0) return
  const stroke: EditStroke = { changes: Array.from(strokeChanges.values()) }
  strokeChanges.clear()
  history.value = commitStroke(history.value, stroke)
}

function onCellPick(index: number) {
  activeColor.value = gridCells.value[index] ?? null
}

function undoEdit() {
  strokeChanges.clear()
  history.value = undo(history.value)
}

function redoEdit() {
  strokeChanges.clear()
  history.value = redo(history.value)
}

function clearEdits() {
  strokeChanges.clear()
  history.value = createHistory()
}

function onKeydown(e: KeyboardEvent) {
  const mod = e.ctrlKey || e.metaKey
  if (!mod) return
  const key = e.key.toLowerCase()
  if (key === 'z' && !e.shiftKey) {
    e.preventDefault()
    undoEdit()
  } else if ((key === 'z' && e.shiftKey) || key === 'y') {
    e.preventDefault()
    redoEdit()
  }
}

onMounted(() => {
  void refreshProjects()
  window.addEventListener('keydown', onKeydown)
})

watch(
  [targetWidth, targetHeight, paletteId, background, maxColors, dither, removeColor],
  scheduleRun,
)
// 实时：拖动这些滑块时尽快刷新预览
watch([tolerance, minCoverage, ditherStrength], onLiveChange)

onUnmounted(() => {
  disposed = true
  window.removeEventListener('keydown', onKeydown)
  clearTimeout(timer)
  if (sourceUrl.value) URL.revokeObjectURL(sourceUrl.value)
})
</script>

<template>
  <div class="min-h-screen bg-slate-100 text-slate-800">
    <header class="border-b border-slate-200 bg-white">
      <div class="mx-auto max-w-5xl px-4 py-4">
        <h1 class="text-xl font-bold">拼豆图纸生成器</h1>
        <p class="mt-0.5 text-xs text-slate-500">
          第一阶段 · 纯本地 · 图片不上传 · 色卡 MARD 221 / 291
        </p>
      </div>
    </header>

    <main class="mx-auto max-w-5xl px-4 py-6">
      <div class="flex flex-col gap-6 lg:grid lg:grid-cols-[320px_1fr] lg:items-start">
        <!-- 左：设置 -->
        <section class="space-y-5 lg:col-start-1 lg:row-start-1">
          <CollapseSection title="1. 选择图片" :open="openSection === 1" @toggle="toggleSection(1)">
            <ImageUploader @select="onSelectFile" />
            <div v-if="hasSource" class="mt-3 flex items-center gap-3">
              <img
                :src="sourceUrl ?? undefined"
                alt="原图"
                class="h-14 w-14 rounded-lg border border-slate-200 object-cover"
              />
              <span class="truncate text-xs text-slate-500">{{ sourceName }}</span>
            </div>
          </CollapseSection>

          <CollapseSection title="2. 网格尺寸" :open="openSection === 2" @toggle="toggleSection(2)">
            <SizeSettings
              :width="targetWidth"
              :height="targetHeight"
              :locked="locked"
              @update:width="onWidth"
              @update:height="onHeight"
              @update:locked="locked = $event"
            />
          </CollapseSection>

          <CollapseSection title="3. 色卡与背景" :open="openSection === 3" @toggle="toggleSection(3)">
            <div class="space-y-3">
              <PaletteSelect v-model="paletteId" :palettes="paletteList" />
              <label class="block">
                <span class="mb-1 block text-xs text-slate-500">颜色数量</span>
                <select
                  v-model.number="maxColors"
                  class="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-400 focus:outline-none"
                >
                  <option :value="0">不限制（用多少算多少）</option>
                  <option v-for="n in COLOR_LIMITS" :key="n" :value="n">{{ n }} 色以内</option>
                </select>
              </label>
              <label class="block">
                <span class="mb-1 block text-xs text-slate-500">抖动</span>
                <select
                  v-model="dither"
                  class="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-400 focus:outline-none"
                >
                  <option value="none">无</option>
                  <option value="floyd-steinberg">误差扩散（Floyd–Steinberg）</option>
                  <option value="ordered">有序抖动（Bayer）</option>
                </select>
              </label>
              <label v-if="dither === 'ordered'" class="block">
                <span class="mb-1 flex items-center justify-between text-xs text-slate-500">
                  <span>抖动强度</span>
                  <span>{{ ditherStrength.toFixed(1) }}</span>
                </span>
                <input
                  type="range"
                  min="0.5"
                  max="2"
                  step="0.1"
                  :value="ditherStrength"
                  class="w-full accent-indigo-500"
                  @input="ditherStrength = Number(($event.target as HTMLInputElement).value)"
                />
              </label>
              <div class="flex gap-2">
                <button
                  type="button"
                  class="flex-1 rounded-lg border px-2 py-2 text-xs transition"
                  :class="background === 'keep' ? 'border-indigo-400 bg-indigo-50 text-indigo-600' : 'border-slate-300 text-slate-500'"
                  @click="background = 'keep'"
                >
                  保留背景
                </button>
                <button
                  type="button"
                  class="flex-1 rounded-lg border px-2 py-2 text-xs transition disabled:cursor-not-allowed disabled:opacity-50"
                  :class="background === 'transparent' ? 'border-indigo-400 bg-indigo-50 text-indigo-600' : 'border-slate-300 text-slate-500'"
                  :disabled="hasSource && !sourceHasAlpha"
                  @click="background = 'transparent'"
                >
                  透明背景
                </button>
                <button
                  type="button"
                  class="flex-1 rounded-lg border px-2 py-2 text-xs transition"
                  :class="background === 'remove' ? 'border-indigo-400 bg-indigo-50 text-indigo-600' : 'border-slate-300 text-slate-500'"
                  @click="background = 'remove'"
                >
                  去除背景
                </button>
              </div>
              <p class="text-[11px] leading-4 text-slate-400">
                「透明背景」仅对自带透明通道的图片（如抠好的 PNG）有效，普通照片与「保留背景」效果相同，请用「去除背景」。
              </p>

              <div
                v-if="background === 'remove'"
                class="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3"
              >
                <div class="flex items-center gap-2">
                  <span
                    class="h-6 w-6 shrink-0 rounded border border-slate-300"
                    :style="{ backgroundColor: removeColorHex ?? '#ffffff' }"
                  />
                  <span class="truncate text-xs text-slate-600">{{ removeColorText }}</span>
                </div>
                <label class="block">
                  <span class="mb-1 flex items-center justify-between text-xs text-slate-500">
                    <span>容差</span>
                    <span>{{ tolerance }}</span>
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    :value="tolerance"
                    class="w-full accent-indigo-500"
                    @input="tolerance = Number(($event.target as HTMLInputElement).value)"
                  />
                </label>
                <label class="block">
                  <span class="mb-1 flex items-center justify-between text-xs text-slate-500">
                    <span>边缘阈值（前景占比）</span>
                    <span>{{ minCoverage }}%</span>
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="50"
                    step="5"
                    :value="minCoverage"
                    class="w-full accent-indigo-500"
                    @input="minCoverage = Number(($event.target as HTMLInputElement).value)"
                  />
                </label>
                <div class="flex gap-2">
                  <button
                    type="button"
                    class="flex-1 rounded-lg border px-2 py-1.5 text-xs transition"
                    :class="picking ? 'border-indigo-400 bg-indigo-50 text-indigo-600' : 'border-slate-300 text-slate-600'"
                    @click="picking = !picking; viewMode = 'pixel'"
                  >
                    {{ picking ? '点击预览拾取…' : '拾取背景色' }}
                  </button>
                  <button
                    type="button"
                    class="flex-1 rounded-lg border border-slate-300 px-2 py-1.5 text-xs text-slate-600 transition"
                    :disabled="!result"
                    @click="autoPickBackground"
                  >
                    自动取四角
                  </button>
                </div>
                <p class="text-[11px] leading-4 text-slate-400">
                  容差越大去除越多；边缘阈值用于过滤零星的残留色块。去掉的格子不放豆子，也不参与配色统计。
                </p>
              </div>
            </div>
          </CollapseSection>

          <CollapseSection title="4. 工程" :open="openSection === 4" @toggle="toggleSection(4)">
            <ProjectPanel
              :projects="projects"
              :can-save="hasSource"
              :busy="projectBusy"
              @save="onSaveProject"
              @load="onLoadProject"
              @delete="onDeleteProject"
              @export-file="onExportProjectFile"
              @import-file="onImportProjectFile"
            />
            <p v-if="projectMessage" class="mt-2 text-xs text-emerald-600">{{ projectMessage }}</p>
            <p v-if="projectError" class="mt-2 text-xs text-red-600">{{ projectError }}</p>
          </CollapseSection>

          <p v-if="error" class="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">
            {{ error }}
          </p>
        </section>

        <!-- 右列：移动端 display:contents 打散，让预览能参与吸顶 -->
        <div class="contents lg:col-start-2 lg:row-start-1 lg:block lg:space-y-5">
        <!-- 预览（窄屏置顶吸顶：调整参数时也能看到完整图） -->
        <div
          class="lg:static lg:order-none lg:mx-0 lg:border-0 lg:bg-transparent lg:p-0"
          :class="
            previewMode === 'sticky'
              ? 'sticky top-0 z-10 order-first -mx-4 border-b border-slate-200 bg-slate-100 px-4 pb-2 pt-1'
              : ''
          "
        >
          <div>
            <div class="mb-2 flex items-center justify-between">
              <div class="flex gap-1 rounded-lg bg-slate-200 p-0.5">
                <button
                  type="button"
                  class="rounded-md px-3 py-1 text-xs font-medium transition"
                  :class="viewMode === 'pixel' ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-500'"
                  @click="viewMode = 'pixel'"
                >
                  像素预览
                </button>
                <button
                  type="button"
                  class="rounded-md px-3 py-1 text-xs font-medium transition"
                  :class="viewMode === 'grid' ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-500'"
                  @click="viewMode = 'grid'"
                >
                  网格图纸
                </button>
              </div>
              <div class="flex items-center gap-3">
                <span v-if="busy" class="text-xs text-slate-400">计算中…</span>
                <label class="flex cursor-pointer items-center gap-1.5 text-xs text-slate-500">
                  <input v-model="livePreview" type="checkbox" class="accent-indigo-500" />
                  实时预览
                </label>
              </div>
            </div>

            <div class="mb-2 flex items-center justify-between lg:hidden">
              <span class="text-[11px] text-slate-400">预览方式（小屏）</span>
              <PreviewModeSwitch v-model="previewMode" />
            </div>

            <div
              v-if="!hasSource"
              class="flex h-56 items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-white text-sm text-slate-400"
            >
              选择一张图片开始
            </div>

            <template v-else-if="result">
              <EditToolbar
                v-if="viewMode === 'pixel'"
                :edit-mode="editMode"
                :tool="editTool"
                :active-color="activeColor"
                :palette="palette"
                :can-undo="canUndo"
                :can-redo="canRedo"
                :edit-count="editCount"
                :busy="busy"
                class="mb-3"
                @update:edit-mode="editMode = $event"
                @update:tool="editTool = $event"
                @update:active-color="activeColor = $event"
                @undo="undoEdit"
                @redo="redoEdit"
                @clear="clearEdits"
              />

              <GridSettings
                v-if="viewMode === 'grid'"
                v-model="gridOptions"
                class="mb-3 rounded-xl border border-slate-200 bg-white p-3"
              />

              <PixelPreview
                v-if="viewMode === 'pixel'"
                :cells="gridCells"
                :width="result.width"
                :height="result.height"
                :palette="palette"
                :samples="result.samples"
                :pick-mode="picking"
                :edit-mode="editMode"
                :tool="editTool"
                @pick="onPick"
                @cell-paint="onCellPaint"
                @cell-pick="onCellPick"
                @paint-end="onPaintEnd"
              />
              <GridPreview
                v-else
                :cells="gridCells"
                :width="result.width"
                :height="result.height"
                :palette="palette"
                :options="gridOptions"
              />
            </template>
          </div>
        </div>

        <!-- 统计 / 导出 / 页脚 -->
        <div class="order-last space-y-5 lg:order-none">
          <ColorStats v-if="result" :stats="gridStats" :palette="palette" />

          <ExportPanel
            v-if="result"
            :cells="gridCells"
            :width="result.width"
            :height="result.height"
            :palette="palette"
            :stats="gridStats"
            :grid-options="gridOptions"
          />

          <footer class="text-xs text-slate-400">
            色卡数据来源：HansBug/pindou-color-data（MIT）。色值为屏幕参考值，请以实物色卡为准。
            <div class="mt-1.5 flex items-center gap-2">
              <span>版本 {{ appVersion }}</span>
              <button
                type="button"
                class="rounded px-1.5 py-0.5 text-slate-400 underline decoration-dotted transition hover:text-slate-600 disabled:opacity-50"
                :disabled="checkingUpdate"
                @click="onCheckUpdate"
              >
                {{ checkingUpdate ? '检查中…' : '检查更新' }}
              </button>
              <span v-if="checkMessage" class="text-slate-400">{{ checkMessage }}</span>
            </div>
          </footer>

          <div
            v-if="previewMode === 'float' && result"
            class="h-[24vh] lg:hidden"
            aria-hidden="true"
          ></div>
        </div>
        </div>
      </div>
    </main>

    <!-- 小屏底部预览小窗 -->
    <div
      v-if="previewMode === 'float' && result"
      class="fixed inset-x-3 bottom-3 z-30 rounded-xl border border-slate-200 bg-white/95 p-2 shadow-lg backdrop-blur lg:hidden"
    >
      <div class="mb-1.5 flex items-center justify-between gap-2">
        <span class="shrink-0 text-[11px] text-slate-400">预览小窗</span>
        <PreviewModeSwitch v-model="previewMode" />
      </div>
      <MiniPreview
        :cells="gridCells"
        :width="result.width"
        :height="result.height"
        :palette="palette"
      />
    </div>

    <!-- 新版本提示（用户点刷新才切换，避免丢掉内存里的作图状态） -->
    <UpdateBanner v-model:dismissed="bannerDismissed" />
  </div>
</template>
