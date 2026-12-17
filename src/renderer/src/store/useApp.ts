import { create } from 'zustand'
import type {
  CatalogSnapshot, ClothingItem, ComponentSlot, EngineInfo, GenderFilter, Job, VehicleClass
} from '@shared/types'

export type View = 'catalog' | 'pack' | 'vehicles' | 'world' | 'anims' | 'editor' | 'outfits' | 'mypack' | 'exports' | 'archives' | 'ragemp' | 'settings'
export type GridMode = 'large' | 'dense'
export type SlotFilter = ComponentSlot | 'all'

interface Toast {
  id: number
  text: string
  tone: 'info' | 'error' | 'success'
}

interface AppState {
  view: View
  gender: GenderFilter
  slot: SlotFilter
  search: string
  only3d: boolean
  gridMode: GridMode
  page: number
  vehicleClass: VehicleClass | 'all'

  catalog: CatalogSnapshot | null
  engine: EngineInfo | null
  loading: boolean

  /** Выбранные в пак id — в порядке добавления (важно для перенумерации) */
  selected: string[]
  /** Активная расцветка в карточке: id → индекс текстуры */
  activeTexture: Record<string, number>
  packName: string
  /** оптимизировать текстуры при сборке */
  optimize: boolean
  setOptimize(v: boolean): void

  jobs: Job[]
  preview3d: string | null
  animView: { dictId: string; clip: string } | null
  toasts: Toast[]

  setView(v: View): void
  setGender(g: GenderFilter): void
  setSlot(s: SlotFilter): void
  setSearch(s: string): void
  setOnly3d(v: boolean): void
  setGridMode(m: GridMode): void
  setPage(p: number): void
  setVehicleClass(c: VehicleClass | 'all'): void
  resetFilters(): void

  toggle(id: string): void
  addMany(ids: string[]): void
  removeMany(ids: string[]): void
  setSelected(ids: string[]): void
  setTexture(id: string, index: number): void
  /** новый список расцветок вещи (после своей расцветки из фото) */
  setItemTextures(id: string, textures: { index: number; file: string }[]): void
  setPackName(name: string): void

  open3d(id: string | null): void
  openAnim(v: { dictId: string; clip: string } | null): void
  upsertJob(job: Job): void
  toast(text: string, tone?: Toast['tone']): void

  init(): Promise<void>
  reloadCatalog(): Promise<void>
}

const SELECTION_KEY = 'cs.selection'

function loadSelection(): { selected: string[]; packName: string } {
  try {
    const raw = localStorage.getItem(SELECTION_KEY)
    if (raw) return JSON.parse(raw)
  } catch {
    /* пусто */
  }
  return { selected: [], packName: 'clothespack1' }
}

let toastSeq = 0

export const useApp = create<AppState>((set, get) => ({
  view: 'catalog',
  gender: 'male',
  slot: 'jbib',
  search: '',
  only3d: false,
  gridMode: 'dense',
  page: 0,
  vehicleClass: 'all',

  catalog: null,
  engine: null,
  loading: true,

  ...loadSelection(),
  activeTexture: {},

  jobs: [],
  preview3d: null,
  animView: null,
  toasts: [],

  setView: (view) => set({ view, page: 0 }),
  setGender: (gender) => set({ gender, page: 0 }),
  setSlot: (slot) => set({ slot, page: 0 }),
  setSearch: (search) => set({ search, page: 0 }),
  setOnly3d: (only3d) => set({ only3d, page: 0 }),
  setGridMode: (gridMode) => set({ gridMode, page: 0 }),
  setPage: (page) => set({ page }),
  setVehicleClass: (vehicleClass) => set({ vehicleClass }),
  resetFilters: () => set({ search: '', only3d: false, slot: 'all', page: 0 }),

  toggle: (id) =>
    set((s) => ({
      selected: s.selected.includes(id) ? s.selected.filter((x) => x !== id) : [...s.selected, id]
    })),
  addMany: (ids) =>
    set((s) => {
      const have = new Set(s.selected)
      return { selected: [...s.selected, ...ids.filter((id) => !have.has(id))] }
    }),
  removeMany: (ids) =>
    set((s) => {
      const drop = new Set(ids)
      return { selected: s.selected.filter((id) => !drop.has(id)) }
    }),
  setSelected: (selected) => set({ selected }),
  setTexture: (id, index) => set((s) => ({ activeTexture: { ...s.activeTexture, [id]: index } })),
  setItemTextures: (id, textures) =>
    set((s) =>
      s.catalog
        ? {
            catalog: {
              ...s.catalog,
              clothing: s.catalog.clothing.map((c) =>
                c.id === id ? { ...c, textures: textures.map((t) => ({ ...c.textures.find((o) => o.file === t.file), ...t })) } : c
              )
            }
          }
        : {}
    ),
  setPackName: (packName) => set({ packName }),
  optimize: (() => {
    try {
      return localStorage.getItem('cs.optimize') !== '0'
    } catch {
      return true
    }
  })(),
  setOptimize: (optimize) => {
    try {
      localStorage.setItem('cs.optimize', optimize ? '1' : '0')
    } catch {
      /* пусто */
    }
    set({ optimize })
  },

  open3d: (preview3d) => set({ preview3d }),
  openAnim: (animView) => set({ animView }),

  upsertJob: (job) => {
    const prev = get().jobs.find((j) => j.id === job.id)
    set((s) => ({ jobs: prev ? s.jobs.map((j) => (j.id === job.id ? job : j)) : [job, ...s.jobs] }))
    if (prev?.status !== 'done' && job.status === 'done') {
      if (job.kind === 'previews') get().reloadCatalog()
      if (job.kind === 'build') get().toast(`DLC собран: ${job.title.replace('Сборка DLC · ', '')}`, 'success')
    }
    if (prev?.status !== 'error' && job.status === 'error') get().toast(job.detail, 'error')
  },

  toast: (text, tone = 'info') => {
    const id = ++toastSeq
    set((s) => ({ toasts: [...s.toasts, { id, text, tone }] }))
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 3500)
  },

  init: async () => {
    const api = window.clothStudio
    api.jobs.onUpdate((job) => get().upsertJob(job))
    const [engine, catalog, jobs] = await Promise.all([api.engine.info(), api.engine.getCatalog(), api.jobs.list()])
    // выкидываем из выбора то, чего больше нет в каталоге
    const ids = new Set(catalog.clothing.map((c) => c.id))
    set({ engine, catalog, jobs, loading: false, selected: get().selected.filter((id) => ids.has(id)) })
  },

  reloadCatalog: async () => {
    const catalog = await window.clothStudio.engine.getCatalog()
    set({ catalog })
  }
}))

// сохраняем выбор между запусками
useApp.subscribe((s, prev) => {
  if (s.selected !== prev.selected || s.packName !== prev.packName) {
    try {
      localStorage.setItem(SELECTION_KEY, JSON.stringify({ selected: s.selected, packName: s.packName }))
    } catch {
      /* пусто */
    }
  }
})

/** Фильтрация каталога одежды по текущим фильтрам */
export function filterClothing(
  items: ClothingItem[],
  f: { gender: GenderFilter; slot: SlotFilter; search: string; only3d: boolean }
): ClothingItem[] {
  const q = f.search.trim().toLowerCase()
  return items.filter(
    (i) =>
      (f.gender === 'all' || i.gender === f.gender) &&
      (f.slot === 'all' || i.slot === f.slot) &&
      (!f.only3d || i.hasPreview) &&
      (!q ||
        i.title.toLowerCase().includes(q) ||
        i.modelFile.toLowerCase().includes(q) ||
        i.sourcePack.toLowerCase().includes(q))
  )
}
