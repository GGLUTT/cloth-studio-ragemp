import { create } from 'zustand'
import type { MapPhotoAsset, MapProject, MapSceneObject } from '@shared/types'

export type GizmoMode = 'translate' | 'rotate' | 'scale'

interface EditorState {
  project: MapProject
  selected: string | null
  mode: GizmoMode
  snap: boolean
  dirty: boolean

  setProject(p: MapProject): void
  patchProject(p: Partial<MapProject>): void
  add(o: Omit<MapSceneObject, 'uid'>): void
  update(uid: string, patch: Partial<MapSceneObject>): void
  remove(uid: string): void
  duplicate(uid: string): void
  select(uid: string | null): void
  setMode(m: GizmoMode): void
  setSnap(v: boolean): void
  addPhoto(p: MapPhotoAsset): void
  updatePhoto(id: string, patch: Partial<MapPhotoAsset>): void
  markSaved(): void
}

const uid = (): string => Math.random().toString(36).slice(2, 10)

export const emptyProject = (): MapProject => ({
  name: 'Новый интерьер',
  packName: 'my_interior',
  origin: [-1050, -2750, 14],
  objects: [],
  photos: []
})

const DRAFT = 'cs.editor.draft'
function loadDraft(): MapProject {
  try {
    const raw = localStorage.getItem(DRAFT)
    if (raw) return JSON.parse(raw)
  } catch {
    /* пусто */
  }
  return emptyProject()
}

export const useEditor = create<EditorState>((set, get) => ({
  project: loadDraft(),
  selected: null,
  mode: 'translate',
  snap: true,
  dirty: false,

  setProject: (project) => set({ project, selected: null, dirty: false }),
  patchProject: (p) => set((s) => ({ project: { ...s.project, ...p }, dirty: true })),
  add: (o) => {
    const obj = { ...o, uid: uid() }
    set((s) => ({ project: { ...s.project, objects: [...s.project.objects, obj] }, selected: obj.uid, dirty: true }))
  },
  update: (id, patch) =>
    set((s) => ({
      project: { ...s.project, objects: s.project.objects.map((o) => (o.uid === id ? { ...o, ...patch } : o)) },
      dirty: true
    })),
  remove: (id) =>
    set((s) => ({
      project: { ...s.project, objects: s.project.objects.filter((o) => o.uid !== id) },
      selected: s.selected === id ? null : s.selected,
      dirty: true
    })),
  duplicate: (id) => {
    const o = get().project.objects.find((x) => x.uid === id)
    if (!o) return
    get().add({ ...o, position: [o.position[0] + 0.5, o.position[1], o.position[2] + 0.5] })
  },
  select: (selected) => set({ selected }),
  setMode: (mode) => set({ mode }),
  setSnap: (snap) => set({ snap }),
  addPhoto: (p) => set((s) => ({ project: { ...s.project, photos: [...s.project.photos, p] }, dirty: true })),
  updatePhoto: (id, patch) =>
    set((s) => ({ project: { ...s.project, photos: s.project.photos.map((p) => (p.id === id ? { ...p, ...patch } : p)) }, dirty: true })),
  markSaved: () => set({ dirty: false })
}))

// черновик — чтобы сцена не терялась при переходе между вкладками и перезапуске
useEditor.subscribe((s, prev) => {
  if (s.project !== prev.project) {
    try {
      localStorage.setItem(DRAFT, JSON.stringify(s.project))
    } catch {
      /* пусто */
    }
  }
})
