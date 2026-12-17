import { useMemo, useState } from 'react'
import { Box, Check, Pencil, X } from 'lucide-react'
import { formatInt, formatSize } from '../../lib/format'
import { useApp } from '../../store/useApp'
import { useBuildDlc } from '../../hooks/useBuildDlc'

/** Плавающая нижняя панель — видна, когда в паке ≥ 1 вещи. */
export function ActionBar() {
  const { selected, catalog, packName, setPackName, toast, setSelected, optimize, setOptimize } = useApp()
  const build = useBuildDlc()
  const [editing, setEditing] = useState(false)

  const sizeBytes = useMemo(() => {
    if (!catalog) return 0
    const ids = new Set(selected)
    return catalog.clothing.reduce((s, i) => (ids.has(i.id) ? s + i.sizeBytes : s), 0)
  }, [catalog, selected])

  if (selected.length === 0) return null

  const saveList = async (): Promise<void> => {
    const path = await window.clothStudio.files.saveList({
      packName,
      itemIds: selected,
      savedAt: new Date().toISOString()
    })
    if (path) toast('Список сохранён', 'success')
  }

  return (
    <div className="pointer-events-none absolute inset-x-8 bottom-5 z-20 animate-rise">
      <div className="pointer-events-auto flex h-[62px] items-center gap-4 rounded-xl border border-line bg-[#121215]/95 pl-5 pr-2.5 shadow-2xl shadow-black/70 backdrop-blur">
        <Check size={17} className="text-accent" strokeWidth={3} />
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="text-[14px] font-semibold text-white">Выбрано {formatInt(selected.length)}</span>
          <span className="text-[11.5px] text-muted">в паке</span>
          {editing ? (
            <input
              autoFocus
              defaultValue={packName}
              maxLength={32}
              onBlur={(e) => {
                const v = e.target.value.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_')
                if (v) setPackName(v)
                setEditing(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                if (e.key === 'Escape') setEditing(false)
              }}
              className="w-40 rounded border border-line bg-elevated px-1.5 py-0.5 font-mono text-[12px] text-white outline-none focus:border-accent"
            />
          ) : (
            <button
              onClick={() => setEditing(true)}
              className="group flex items-center gap-1 text-[11.5px] text-zinc-300 hover:text-white"
              title="Переименовать пак"
            >
              {packName}
              <Pencil size={11} className="opacity-0 transition-opacity group-hover:opacity-100" />
            </button>
          )}
        </div>
        <div className="h-6 w-px bg-line" />
        <span className="text-[11.5px] text-muted">{formatSize(sizeBytes)} · все расцветки</span>
        <label
          className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-zinc-300"
          title="Тяжёлые текстуры (без сжатия или больше 2048) сжимаются в DXT как у Rockstar — пак в 2–4 раза легче. Каждая проверяется: если сжатие заметно на глаз, текстура остаётся как была"
        >
          <input type="checkbox" checked={optimize} onChange={(e) => setOptimize(e.target.checked)} className="accent-[#2563eb]" />
          Оптимизировать текстуры
        </label>

        <div className="ml-auto flex items-center gap-2">
          <button
            className="btn-ghost h-11 px-4"
            onClick={() => {
              const n = selected.length
              setSelected([])
              toast(`Выделение снято со всех вещей (${n})`)
            }}
            title="Снять выделение со всех вещей"
          >
            <X size={16} /> Снять всё
          </button>
          <button className="btn-ghost h-11 px-5" onClick={saveList}>
            Сохранить список
          </button>
          <button className="btn-primary h-11 px-6 uppercase tracking-wide" onClick={build} disabled={!catalog}>
            <Box size={17} />
            Собрать DLC
          </button>
        </div>
      </div>
    </div>
  )
}
