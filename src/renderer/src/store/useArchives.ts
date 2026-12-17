import { create } from 'zustand'
import type { ArchiveEntry, ArchiveNode, ArchiveScanResult, Job, LogEntry } from '@shared/types'
import { useApp } from './useApp'
import { cleanError } from '../hooks/useBuildDlc'

const LOG_LIMIT = 1500

interface ArchivesState {
  roots: string[]
  scan: ArchiveScanResult | null
  scanning: boolean
  /** id выбранного узла дерева */
  selectedId: string | null
  /** отмеченные для выгрузки id */
  checked: Set<string>
  /** раскрытые узлы (вложенные архивы) */
  expanded: Set<string>
  /** содержимое выбранного архива: id → файлы */
  entries: Record<string, ArchiveEntry[] | 'loading' | { error: string }>
  filter: string
  outDir: string
  verifyHash: boolean
  showLog: boolean
  log: LogEntry[]
  logLevel: 'all' | 'warn'
  /** текущая задача выгрузки/сканирования (для статус-бара) */
  activeJobId: string | null

  init(): Promise<void>
  rescan(): Promise<void>
  pickRoots(): Promise<void>
  removeRoot(r: string): Promise<void>
  select(id: string | null): void
  toggleExpand(id: string): void
  toggleCheck(id: string): void
  checkAll(on: boolean): void
  loadEntries(node: ArchiveNode): Promise<void>
  setFilter(q: string): void
  pickOutDir(): Promise<void>
  setVerifyHash(v: boolean): void
  exportChecked(all?: boolean): Promise<void>
  cancelActive(): Promise<void>
  setShowLog(v: boolean): void
  setLogLevel(l: 'all' | 'warn'): void
  clearLog(): Promise<void>
  openLogFile(): Promise<void>
}

/** Плоский обход дерева */
export function flatten(nodes: ArchiveNode[], depth = 0, out: { node: ArchiveNode; depth: number }[] = []): { node: ArchiveNode; depth: number }[] {
  for (const n of nodes) {
    out.push({ node: n, depth })
    flatten(n.children, depth + 1, out)
  }
  return out
}

export function findNode(nodes: ArchiveNode[], id: string): ArchiveNode | null {
  for (const n of nodes) {
    if (n.id === id) return n
    const c = findNode(n.children, id)
    if (c) return c
  }
  return null
}

let logBound = false

export const useArchives = create<ArchivesState>((set, get) => ({
  roots: [],
  scan: null,
  scanning: false,
  selectedId: null,
  checked: new Set(),
  expanded: new Set(),
  entries: {},
  filter: '',
  outDir: '',
  verifyHash: true,
  showLog: true,
  log: [],
  logLevel: 'all',
  activeJobId: null,

  init: async () => {
    const api = window.clothStudio
    const cfg = await api.settings.get()
    set({ roots: cfg.archiveRoots ?? [], outDir: cfg.archiveOutDir ?? '' })
    if (!logBound) {
      logBound = true
      const initial = await api.log.list(LOG_LIMIT)
      set({ log: initial })
      api.log.onEntry((e) => set((s) => ({ log: [...s.log.slice(-(LOG_LIMIT - 1)), e] })))
      // статус-бар: по завершении задачи снимаем «активную»
      api.jobs.onUpdate((job: Job) => {
        if (job.id === get().activeJobId && job.status !== 'running' && job.status !== 'queued') set({ activeJobId: null })
      })
    }
    if ((cfg.archiveRoots ?? []).length && !get().scan) await get().rescan()
  },

  rescan: async () => {
    const roots = get().roots
    set({ scanning: true })
    try {
      const r = await window.clothStudio.archive.scan(roots)
      const ids = new Set(flatten(r.archives).map((x) => x.node.id))
      set((s) => ({
        scan: r,
        roots: r.roots,
        entries: {},
        checked: new Set([...s.checked].filter((id) => ids.has(id))),
        selectedId: s.selectedId && ids.has(s.selectedId) ? s.selectedId : (r.archives[0]?.id ?? null)
      }))
    } catch (e) {
      useApp.getState().toast(cleanError(e), 'error')
    } finally {
      set({ scanning: false })
    }
  },

  pickRoots: async () => {
    const roots = await window.clothStudio.archive.pickRoots()
    if (!roots) return
    set({ roots })
    await get().rescan()
  },

  removeRoot: async (r) => {
    const roots = get().roots.filter((x) => x !== r)
    await window.clothStudio.settings.set({ archiveRoots: roots })
    set({ roots })
    await get().rescan()
  },

  select: (id) => {
    set({ selectedId: id })
    const n = id && get().scan ? findNode(get().scan!.archives, id) : null
    if (n && !n.error && get().entries[n.id] === undefined) void get().loadEntries(n)
  },

  toggleExpand: (id) =>
    set((s) => {
      const expanded = new Set(s.expanded)
      expanded.has(id) ? expanded.delete(id) : expanded.add(id)
      return { expanded }
    }),

  toggleCheck: (id) =>
    set((s) => {
      const checked = new Set(s.checked)
      checked.has(id) ? checked.delete(id) : checked.add(id)
      return { checked }
    }),

  checkAll: (on) => set((s) => ({ checked: on && s.scan ? new Set(flatten(s.scan.archives).map((x) => x.node.id)) : new Set() })),

  loadEntries: async (node) => {
    set((s) => ({ entries: { ...s.entries, [node.id]: 'loading' } }))
    try {
      const list = await window.clothStudio.archive.entries(node.diskPath, node.innerPath)
      set((s) => ({ entries: { ...s.entries, [node.id]: list } }))
    } catch (e) {
      set((s) => ({ entries: { ...s.entries, [node.id]: { error: cleanError(e) } } }))
    }
  },

  setFilter: (filter) => set({ filter }),

  pickOutDir: async () => {
    const dir = await window.clothStudio.files.pickFolder('Папка для выгрузки архивов')
    if (!dir) return
    await window.clothStudio.settings.set({ archiveOutDir: dir })
    set({ outDir: dir })
  },

  setVerifyHash: (verifyHash) => set({ verifyHash }),

  exportChecked: async (all = false) => {
    const s = get()
    if (!s.scan) return
    const nodes = flatten(s.scan.archives).map((x) => x.node)
    const picked = all ? nodes : nodes.filter((n) => s.checked.has(n.id) || n.id === s.selectedId)
    if (picked.length === 0) {
      useApp.getState().toast('Отметьте архивы для выгрузки', 'error')
      return
    }
    try {
      const job = await window.clothStudio.archive.export({
        items: picked.map((n) => ({ diskPath: n.diskPath, innerPath: n.innerPath })),
        outputDir: s.outDir,
        verifyHash: s.verifyHash
      })
      useApp.getState().upsertJob(job)
      set({ activeJobId: job.id, showLog: true })
    } catch (e) {
      useApp.getState().toast(cleanError(e), 'error')
    }
  },

  cancelActive: async () => {
    const id = get().activeJobId
    if (!id) return
    const ok = await window.clothStudio.jobs.cancel(id)
    useApp.getState().toast(ok ? 'Выгрузка остановлена' : 'Задача уже завершилась', ok ? 'info' : 'error')
  },

  setShowLog: (showLog) => set({ showLog }),
  setLogLevel: (logLevel) => set({ logLevel }),
  clearLog: async () => {
    await window.clothStudio.log.clear()
    set({ log: [] })
  },
  openLogFile: async () => {
    try {
      await window.clothStudio.files.openPath(await window.clothStudio.log.file())
    } catch (e) {
      useApp.getState().toast(cleanError(e), 'error')
    }
  }
}))
