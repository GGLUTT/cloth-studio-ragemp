import type { CatalogSnapshot } from '@shared/types'
import { countLabel } from '../lib/format'
import { useApp } from '../store/useApp'
import { cleanError } from './useBuildDlc'

function report(snap: CatalogSnapshot): void {
  const { toast } = useApp.getState()
  const parts = [
    countLabel(snap.clothing.length, ['вещь', 'вещи', 'вещей']),
    countLabel(snap.vehicles.length, ['машина', 'машины', 'машин'])
  ]
  toast(`Каталог: ${parts.join(' · ')}`, snap.clothing.length + snap.vehicles.length ? 'success' : 'info')
  for (const w of snap.warnings.slice(0, 3)) toast(w, 'error')
}

function apply(snap: CatalogSnapshot): void {
  const ids = new Set(snap.clothing.map((c) => c.id))
  useApp.setState((s) => ({ catalog: snap, selected: s.selected.filter((id) => ids.has(id)) }))
}

/** Подключить папку(и) с DLC и пересканировать. */
export async function connectDlc(): Promise<void> {
  try {
    const snap = await window.clothStudio.engine.connectDlc()
    if (!snap) return
    apply(snap)
    report(snap)
  } catch (e) {
    useApp.getState().toast(cleanError(e), 'error')
  }
}

export async function rescanCatalog(): Promise<void> {
  try {
    const snap = await window.clothStudio.engine.rescan()
    apply(snap)
    report(snap)
  } catch (e) {
    useApp.getState().toast(cleanError(e), 'error')
  }
}

/** Пакетный рендер превью (одежда или машины). */
export async function renderPreviews(ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const { upsertJob, toast } = useApp.getState()
  try {
    const job = await window.clothStudio.engine.renderPreviews(ids)
    upsertJob(job)
    toast(`Рендер превью: ${ids.length} шт. — прогресс в «Выгрузках»`)
  } catch (e) {
    toast(cleanError(e), 'error')
  }
}
