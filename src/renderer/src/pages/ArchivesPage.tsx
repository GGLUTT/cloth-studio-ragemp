import { useEffect, useMemo } from 'react'
import clsx from 'clsx'
import { Archive, Download, FolderOpen, FolderSearch, Loader2, RefreshCw, ScrollText, Square, X } from 'lucide-react'
import { PageHeader } from '../components/shell/PageHeader'
import { EmptyState } from '../components/catalog/EmptyState'
import { ArchiveTree } from '../components/archives/ArchiveTree'
import { ArchiveDetails } from '../components/archives/ArchiveDetails'
import { LogConsole } from '../components/archives/LogConsole'
import { findNode, useArchives } from '../store/useArchives'
import { useApp } from '../store/useApp'
import { formatKiB } from '../lib/format'

/**
 * Вкладка «Архивы» — файловый менеджер RPF:
 *  верх: сводка и кнопки (Обновить / Выбрать папку / Скачать / Выгрузить все / Отмена / Журнал);
 *  слева: дерево архивов; справа: детали выбранного; низ: журнал и статус-бар прогресса.
 */
export function ArchivesPage() {
  const s = useArchives()
  const jobs = useApp((st) => st.jobs)
  const engine = useApp((st) => st.engine)

  useEffect(() => {
    void useArchives.getState().init()
  }, [])

  // горячая клавиша F5 — пересканировать
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'F5') {
        e.preventDefault()
        void useArchives.getState().rescan()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const selected = useMemo(() => (s.scan && s.selectedId ? findNode(s.scan.archives, s.selectedId) : null), [s.scan, s.selectedId])
  const active = s.activeJobId ? jobs.find((j) => j.id === s.activeJobId) : undefined
  const running = s.scanning || (active && (active.status === 'running' || active.status === 'queued'))
  const nChecked = s.checked.size || (s.selectedId ? 1 : 0)

  return (
    <div className="flex h-full min-h-0 flex-col px-8 pb-4">
      <PageHeader
        icon={<Archive size={18} />}
        title="Архивы"
        subtitle="Поиск .rpf в папках, структура вложенных архивов и выгрузка на диск с проверкой."
        right={
          <span>
            Движок: {engine?.mode === 'native' ? 'ClothStudio.Engine' : 'демо (только заголовки RPF, без вложенных)'}
          </span>
        }
      />

      {/* сводка */}
      <div className="card-surface mt-4 shrink-0 px-4 py-2.5 font-mono text-[11.5px] leading-[1.6] text-muted">
        <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
          <span>Папки:</span>
          {s.roots.length === 0 && <span className="text-dim">не выбраны</span>}
          {s.roots.map((r) => (
            <span key={r} className="flex items-center gap-1 rounded bg-elevated px-1.5 text-zinc-300">
              <span className="max-w-[360px] truncate" title={r}>
                {r}
              </span>
              <button className="text-muted hover:text-white" onClick={() => s.removeRoot(r)} title="Убрать">
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
        <div>
          {s.scan
            ? `Найдено RPF: ${s.scan.total} · на диске ${s.scan.archives.length} · ${formatKiB(s.scan.sizeBytes)} · ${s.scan.elapsedMs} мс` +
              (s.scan.warnings.length ? ` · предупреждений: ${s.scan.warnings.length}` : '')
            : 'Сканирование ещё не выполнялось'}
        </div>
        <div>
          Выгрузка в: <span className="text-zinc-300">{s.outDir || '<рабочая папка>/archives'}</span>
          <button className="link-btn ml-2" onClick={s.pickOutDir}>
            изменить
          </button>
          <label className="ml-4 inline-flex items-center gap-1.5">
            <input type="checkbox" className="accent-accent" checked={s.verifyHash} onChange={(e) => s.setVerifyHash(e.target.checked)} />
            проверять sha256
          </label>
        </div>
      </div>

      {/* кнопки */}
      <div className="mt-3 flex shrink-0 flex-wrap items-center gap-2">
        <button className="btn-ghost h-9 text-[12px]" onClick={s.rescan} disabled={!!running || s.roots.length === 0} title="F5">
          {s.scanning ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Обновить (F5)
        </button>
        <button className="btn-ghost h-9 text-[12px]" onClick={s.pickRoots} disabled={!!running}>
          <FolderSearch size={14} /> Выбрать папку
        </button>
        <button className="btn-primary h-9 text-[12px]" onClick={() => s.exportChecked(false)} disabled={!!running || !s.scan || nChecked === 0}>
          <Download size={14} /> Скачать {nChecked > 1 ? `(${nChecked})` : ''}
        </button>
        <button className="btn-ghost h-9 text-[12px]" onClick={() => s.exportChecked(true)} disabled={!!running || !s.scan || s.scan.total === 0}>
          <Download size={14} /> Выгрузить все
        </button>
        <button className="btn-ghost h-9 text-[12px] hover:border-red-500/60 hover:text-red-300" onClick={s.cancelActive} disabled={!active || !running}>
          <Square size={12} fill="currentColor" /> Отмена
        </button>
        <button className={clsx('btn-ghost h-9 text-[12px]', s.showLog && 'border-accent/60 text-white')} onClick={() => s.setShowLog(!s.showLog)}>
          <ScrollText size={14} /> {s.showLog ? 'Скрыть журнал' : 'Показать журнал'}
        </button>
        <span className="flex-1" />
        <input
          value={s.filter}
          onChange={(e) => s.setFilter(e.target.value)}
          placeholder="фильтр по имени или пути…"
          className="h-9 w-64 rounded-lg border border-line bg-elevated px-3 text-[12px] text-zinc-100 outline-none focus:border-accent"
        />
      </div>

      {/* файловый менеджер */}
      <div className="mt-3 grid min-h-0 flex-1 grid-cols-[minmax(380px,1fr)_minmax(420px,1.2fr)] gap-3">
        <div className="card-surface flex min-h-0 flex-col overflow-hidden">
          {!s.scan || s.scan.archives.length === 0 ? (
            <EmptyState
              hint={s.roots.length === 0 ? 'Выберите папку с архивами (dlcpacks, client_packages) или отдельный .rpf.' : 'В выбранных папках не найдено .rpf.'}
              action={{ label: 'Выбрать папку', onClick: s.pickRoots }}
            />
          ) : (
            <ArchiveTree />
          )}
        </div>
        <div className="card-surface min-h-0 overflow-hidden">
          <ArchiveDetails node={selected} />
        </div>
      </div>

      {/* журнал */}
      {s.showLog && (
        <div className="card-surface mt-3 h-[200px] shrink-0 overflow-hidden">
          <LogConsole />
        </div>
      )}

      {/* статус-бар */}
      <div className="mt-3 flex h-9 shrink-0 items-center gap-3 rounded-lg border border-line bg-panel px-3 text-[12px]">
        {active ? (
          <>
            <span className={clsx('shrink-0', active.status === 'error' ? 'text-red-300' : active.status === 'done' ? 'text-emerald-300' : 'text-amber-300')}>
              {active.title}
            </span>
            <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-elevated">
              <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${Math.round(active.progress * 100)}%` }} />
            </div>
            <span className="w-10 shrink-0 text-right tabular-nums text-zinc-300">{Math.round(active.progress * 100)}%</span>
            <span className="max-w-[40%] truncate text-muted" title={active.detail}>
              {active.detail}
            </span>
            {active.outputPath && active.status === 'done' && (
              <button className="link-btn flex items-center gap-1" onClick={() => window.clothStudio.files.openPath(active.outputPath!)}>
                <FolderOpen size={12} /> открыть папку
              </button>
            )}
          </>
        ) : (
          <span className="text-muted">
            {s.scanning ? 'Сканирование…' : s.scan ? `Готово · отмечено для выгрузки: ${s.checked.size}` : 'Нет активных задач'}
          </span>
        )}
      </div>
    </div>
  )
}
