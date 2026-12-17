import { create } from 'zustand'
import type { Job } from '@shared/types'
import type {
  RmCategory, RmDecodeResult, RmFile, RmFormatId, RmInspection, RmProviderStatus, RmScanProgress, RmServerProject, RmSettings, RmStats, RmStatus
} from '@shared/ragemp'
import { useApp } from './useApp'
import { cleanError } from '../hooks/useBuildDlc'

export type RmTab = 'overview' | 'scanner' | 'client' | 'dlc' | 'cef' | 'inspector' | 'recovered' | 'logs'

export const RM_TABS: { id: RmTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'scanner', label: 'Cache Scanner' },
  { id: 'client', label: 'Client Decoder' },
  { id: 'dlc', label: 'DLC Recovery' },
  { id: 'cef', label: 'CEF Recovery' },
  { id: 'inspector', label: 'File Inspector' },
  { id: 'recovered', label: 'Recovered Files' },
  { id: 'logs', label: 'Operation Logs' }
]

export interface RmFilter {
  search: string
  status: RmStatus | 'all'
  format: RmFormatId | 'all'
  category: RmCategory | 'all'
}

interface RageMpState {
  tab: RmTab
  settings: RmSettings
  /** id → файл (инкрементально обновляется из IPC) */
  files: Map<string, RmFile>
  order: string[]
  stats: RmStats | null
  scanRoot: string
  scanPhase: RmScanProgress['phase'] | null
  looksLikeRageCache: boolean
  scanJobId: string | null
  decodeJobId: string | null
  decodeResult: RmDecodeResult | null
  selectedId: string | null
  checked: Set<string>
  filter: RmFilter
  inspection: RmInspection | null
  inspecting: boolean
  providers: RmProviderStatus | null
  server: RmServerProject | null
  serverLoading: boolean
  /** размеры панелей (persist) */
  panes: Record<string, number>
  initialized: boolean

  init(): Promise<void>
  setTab(t: RmTab): void
  pickCacheDir(): Promise<void>
  pickOutDir(): Promise<void>
  pickServerDir(): Promise<void>
  pickMappingFiles(): Promise<void>
  removeMappingFile(f: string): Promise<void>
  setIncludeUnknown(v: boolean): Promise<void>
  /** ручной ввод путей (вставка из буфера) */
  setPaths(patch: Partial<Pick<RmSettings, 'cacheDir' | 'outDir' | 'serverDir'>>): Promise<void>
  scan(rehash?: boolean): Promise<void>
  decode(ids: string[] | 'all' | 'checked', opts?: { useSource?: boolean }): Promise<void>
  cancel(): Promise<void>
  select(id: string | null): void
  toggleCheck(id: string): void
  checkMany(ids: string[], on: boolean): void
  clearChecked(): void
  setFilter(p: Partial<RmFilter>): void
  loadInspection(id: string): Promise<void>
  loadProviders(): Promise<void>
  loadServer(): Promise<void>
  setPane(key: string, size: number): void
}

const PANES_KEY = 'cs.ragemp.panes'
const loadPanes = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(PANES_KEY) ?? '{}')
  } catch {
    return {}
  }
}

const EMPTY_SETTINGS: RmSettings = { cacheDir: '', outDir: '', serverDir: '', mappingFiles: [], includeUnknown: false }

let bound = false

export const useRageMp = create<RageMpState>((set, get) => ({
  tab: 'overview',
  settings: EMPTY_SETTINGS,
  files: new Map(),
  order: [],
  stats: null,
  scanRoot: '',
  scanPhase: null,
  looksLikeRageCache: false,
  scanJobId: null,
  decodeJobId: null,
  decodeResult: null,
  selectedId: null,
  checked: new Set(),
  filter: { search: '', status: 'all', format: 'all', category: 'all' },
  inspection: null,
  inspecting: false,
  providers: null,
  server: null,
  serverLoading: false,
  panes: loadPanes(),
  initialized: false,

  init: async () => {
    const api = window.clothStudio.ragemp
    const settings = await api.getSettings()
    set({ settings })
    if (!bound) {
      bound = true
      api.onScanProgress((p) => {
        const s = get()
        if (p.jobId !== s.scanJobId && s.scanJobId) return
        const files = new Map(s.files)
        const order = [...s.order]
        for (const f of p.files) {
          if (!files.has(f.id)) order.push(f.id)
          files.set(f.id, f)
        }
        set({ files, order, stats: p.stats, scanPhase: p.phase })
      })
      api.onDecodeProgress((p) => {
        const s = get()
        const files = new Map(s.files)
        for (const f of p.files) files.set(f.id, f)
        set({ files })
        if (p.done) api.lastDecode().then((r) => set({ decodeResult: r }))
      })
      window.clothStudio.jobs.onUpdate((job: Job) => {
        const s = get()
        const finished = job.status !== 'running' && job.status !== 'queued'
        if (job.id === s.scanJobId && finished) {
          set({ scanJobId: null, scanPhase: 'done' })
          api.lastScan().then((r) => {
            if (!r) return
            const files = new Map(r.files.map((f) => [f.id, f]))
            set({ files, order: r.files.map((f) => f.id), stats: r.stats, scanRoot: r.root, looksLikeRageCache: r.looksLikeRageCache })
          })
        }
        if (job.id === s.decodeJobId && finished) {
          set({ decodeJobId: null })
          api.lastDecode().then((r) => set({ decodeResult: r }))
          if (s.selectedId) void get().loadInspection(s.selectedId)
        }
      })
    }
    if (!get().initialized) {
      const last = await api.lastScan()
      if (last) {
        set({
          files: new Map(last.files.map((f) => [f.id, f])),
          order: last.files.map((f) => f.id),
          stats: last.stats,
          scanRoot: last.root,
          looksLikeRageCache: last.looksLikeRageCache,
          scanPhase: 'done'
        })
      }
      set({ initialized: true, decodeResult: await api.lastDecode() })
    }
  },

  setTab: (tab) => set({ tab }),

  pickCacheDir: async () => {
    const dir = await window.clothStudio.ragemp.pickCacheDir()
    if (dir) set((s) => ({ settings: { ...s.settings, cacheDir: dir } }))
  },
  pickOutDir: async () => {
    const dir = await window.clothStudio.ragemp.pickOutDir()
    if (dir) set((s) => ({ settings: { ...s.settings, outDir: dir } }))
  },
  pickServerDir: async () => {
    const dir = await window.clothStudio.ragemp.pickServerDir()
    if (dir) {
      set((s) => ({ settings: { ...s.settings, serverDir: dir }, server: null }))
      await get().loadServer()
    }
  },
  pickMappingFiles: async () => {
    const files = await window.clothStudio.ragemp.pickMappingFiles()
    if (files) set((s) => ({ settings: { ...s.settings, mappingFiles: files } }))
  },
  removeMappingFile: async (f) => {
    const next = await window.clothStudio.ragemp.setSettings({ mappingFiles: get().settings.mappingFiles.filter((x) => x !== f) })
    set({ settings: next })
  },
  setIncludeUnknown: async (v) => set({ settings: await window.clothStudio.ragemp.setSettings({ includeUnknown: v }) }),
  setPaths: async (patch) => {
    const settings = await window.clothStudio.ragemp.setSettings(patch)
    set({ settings, ...(patch.serverDir !== undefined ? { server: null } : {}) })
  },

  scan: async (rehash = false) => {
    const { settings } = get()
    if (!settings.cacheDir) {
      useApp.getState().toast('Select the RAGE MP cache folder first', 'error')
      return
    }
    try {
      const job = await window.clothStudio.ragemp.scan(settings.cacheDir, { rehash })
      useApp.getState().upsertJob(job)
      set({ scanJobId: job.id, files: new Map(), order: [], stats: null, scanPhase: 'listing', scanRoot: settings.cacheDir, selectedId: null, checked: new Set(), inspection: null, decodeResult: null })
    } catch (e) {
      useApp.getState().toast(cleanError(e), 'error')
    }
  },

  decode: async (which, opts = {}) => {
    const s = get()
    const ids = which === 'all' ? [] : which === 'checked' ? [...s.checked] : which
    if (which !== 'all' && ids.length === 0) {
      useApp.getState().toast('Nothing selected', 'error')
      return
    }
    try {
      const job = await window.clothStudio.ragemp.decode({
        fileIds: ids,
        outputDir: s.settings.outDir,
        includeUnknown: s.settings.includeUnknown,
        mappingFiles: s.settings.mappingFiles,
        sourceDir: opts.useSource !== false && s.settings.serverDir ? s.settings.serverDir : undefined
      })
      useApp.getState().upsertJob(job)
      set({ decodeJobId: job.id })
    } catch (e) {
      useApp.getState().toast(cleanError(e), 'error')
    }
  },

  cancel: async () => {
    const id = get().decodeJobId ?? get().scanJobId
    if (!id) return
    const ok = await window.clothStudio.jobs.cancel(id)
    useApp.getState().toast(ok ? 'Cancelling…' : 'Job already finished', ok ? 'info' : 'error')
  },

  select: (id) => {
    set({ selectedId: id })
    if (id) void get().loadInspection(id)
    else set({ inspection: null })
  },
  toggleCheck: (id) =>
    set((s) => {
      const checked = new Set(s.checked)
      checked.has(id) ? checked.delete(id) : checked.add(id)
      return { checked }
    }),
  checkMany: (ids, on) =>
    set((s) => {
      const checked = new Set(s.checked)
      for (const id of ids) on ? checked.add(id) : checked.delete(id)
      return { checked }
    }),
  clearChecked: () => set({ checked: new Set() }),
  setFilter: (p) => set((s) => ({ filter: { ...s.filter, ...p } })),

  loadInspection: async (id) => {
    set({ inspecting: true })
    try {
      const inspection = await window.clothStudio.ragemp.inspect(id)
      if (get().selectedId === id) set({ inspection, inspecting: false })
    } catch (e) {
      set({ inspecting: false, inspection: null })
      useApp.getState().toast(cleanError(e), 'error')
    }
  },

  loadProviders: async () => set({ providers: await window.clothStudio.ragemp.providers() }),

  loadServer: async () => {
    const { settings, scanRoot } = get()
    if (!settings.serverDir) return
    set({ serverLoading: true })
    try {
      const server = await window.clothStudio.ragemp.serverProject(settings.serverDir, scanRoot || null)
      set({ server, serverLoading: false })
    } catch (e) {
      set({ serverLoading: false })
      useApp.getState().toast(cleanError(e), 'error')
    }
  },

  setPane: (key, size) =>
    set((s) => {
      const panes = { ...s.panes, [key]: size }
      try {
        localStorage.setItem(PANES_KEY, JSON.stringify(panes))
      } catch {
        /* пусто */
      }
      return { panes }
    })
}))

/** Файлы по фильтру в порядке сканирования */
export function filteredFiles(s: Pick<RageMpState, 'files' | 'order' | 'filter'>, extra?: (f: RmFile) => boolean): RmFile[] {
  const q = s.filter.search.trim().toLowerCase()
  const out: RmFile[] = []
  for (const id of s.order) {
    const f = s.files.get(id)
    if (!f) continue
    if (s.filter.status !== 'all' && f.status !== s.filter.status) continue
    if (s.filter.format !== 'all' && f.detection.format !== s.filter.format) continue
    if (s.filter.category !== 'all' && f.category !== s.filter.category) continue
    if (extra && !extra(f)) continue
    if (q && !(f.cacheName.toLowerCase().includes(q) || f.detection.label.toLowerCase().includes(q) || (f.originalPath ?? '').toLowerCase().includes(q) || (f.sha256 ?? '').startsWith(q))) continue
    out.push(f)
  }
  return out
}

export const STATUS_LABEL: Record<RmStatus, string> = {
  pending: 'Pending',
  recognized: 'Recognized',
  decoded: 'Decoded',
  decompressed: 'Decompressed',
  'recovered-from-source': 'Recovered from Source',
  'already-readable': 'Already Readable',
  'encrypted-key-required': 'Encrypted — Key Required',
  'unsupported-format': 'Unsupported Format',
  corrupted: 'Corrupted',
  'failed-validation': 'Failed Validation',
  'sensitive-skipped': 'Sensitive — Skipped'
}

export const STATUS_TONE: Record<RmStatus, string> = {
  pending: 'text-dim',
  recognized: 'text-sky-300',
  decoded: 'text-emerald-300',
  decompressed: 'text-emerald-300',
  'recovered-from-source': 'text-emerald-300',
  'already-readable': 'text-emerald-200',
  'encrypted-key-required': 'text-amber-300',
  'unsupported-format': 'text-zinc-400',
  corrupted: 'text-red-300',
  'failed-validation': 'text-red-300',
  'sensitive-skipped': 'text-fuchsia-300'
}
