import clsx from 'clsx'
import { AlertTriangle, Archive, Ban, Box, CheckCircle2, Download, FolderOpen, HardDriveDownload, Image, Loader2, Map as MapIcon, Gauge, RefreshCw, ScanSearch, Square, Sticker } from 'lucide-react'
import type { Job, JobKind } from '@shared/types'
import { PageHeader } from '../components/shell/PageHeader'
import { EmptyState } from '../components/catalog/EmptyState'
import { formatSize, formatTime } from '../lib/format'
import { useApp } from '../store/useApp'
import { cleanError } from '../hooks/useBuildDlc'

const KIND_ICON: Record<JobKind, typeof Box> = { build: Box, previews: Image, scan: ScanSearch, map: MapIcon, vinyl: Sticker, handling: Gauge, archive: Archive, ragemp: HardDriveDownload }
const STATUS_LABEL: Record<Job['status'], string> = {
  queued: 'В очереди',
  running: 'Выполняется',
  done: 'Готово',
  error: 'Ошибка',
  cancelled: 'Остановлено'
}

/** Какие задачи можно остановить (чтение каталога — нельзя, без него приложение пустое) */
const CANCELLABLE: JobKind[] = ['build', 'map', 'vinyl', 'previews', 'handling', 'archive', 'ragemp']

export function ExportsPage() {
  const jobs = useApp((s) => s.jobs)
  const toast = useApp((s) => s.toast)

  const rebuild = async (): Promise<void> => {
    try {
      const dir = await window.clothStudio.files.pickFolder('Папка прошлой сборки (selected_clothing/<пак>) или вся папка selected_clothing')
      if (!dir) return
      const r = await window.clothStudio.engine.rebuildDlc(dir)
      useApp.getState().upsertJob(r.first)
      toast(`Пересобираю паков: ${r.count} — по очереди, те же вещи и номера`)
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  const stop = async (job: Job): Promise<void> => {
    try {
      const ok = await window.clothStudio.jobs.cancel(job.id)
      toast(ok ? `Остановлено: ${job.title}` : 'Задача уже завершилась', ok ? 'info' : 'error')
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  const open = async (p: string): Promise<void> => {
    try {
      await window.clothStudio.files.openPath(p)
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  return (
    <div className="h-full overflow-y-auto px-8 pb-10">
      <PageHeader
        icon={<Download size={18} />}
        title="Выгрузки"
        subtitle="Фоновые задачи: чтение DLC, рендер превью и сборка паков."
        right={
          <div className="flex gap-2">
          <button
            className="btn-ghost h-9 text-[12px]"
            onClick={rebuild}
            title="Собрать прошлые паки заново по их build_report.json — те же вещи в том же порядке, номера не меняются. Данные вещей переносятся из исходных .ymt"
          >
            <RefreshCw size={15} /> Пересобрать по отчётам
          </button>
          </div>
        }
      />
      {jobs.length === 0 ? (
        <EmptyState hint="Здесь появятся задачи после «Подключить DLC», «Создать превью» или «Собрать DLC»." />
      ) : (
        <div className="mt-5 space-y-2.5">
          {jobs.map((job) => {
            const Icon = KIND_ICON[job.kind]
            const pct = Math.round(job.progress * 100)
            return (
              <div key={job.id} className="card-surface flex items-center gap-4 px-5 py-4">
                <span
                  className={clsx(
                    'grid h-10 w-10 shrink-0 place-items-center rounded-lg',
                    job.status === 'error' ? 'bg-red-500/10 text-red-400' : 'bg-accent-soft text-accent'
                  )}
                >
                  <Icon size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-3">
                    <span className="truncate text-[13.5px] font-semibold text-white">{job.title}</span>
                    <StatusPill job={job} />
                    <span className="ml-auto shrink-0 text-[11px] text-dim">{formatTime(job.createdAt)}</span>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[12px] text-muted">
                    <span className="truncate">
                      {job.detail}
                      {job.status === 'done' && job.sizeBytes != null && ` · ${formatSize(job.sizeBytes)}`}
                    </span>
                    {job.status === 'running' && <span className="ml-auto shrink-0 tabular-nums text-zinc-300">{pct}%</span>}
                  </div>
                  {(job.status === 'running' || job.status === 'queued') && (
                    <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-elevated">
                      <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${pct}%` }} />
                    </div>
                  )}
                </div>
                {(job.status === 'running' || job.status === 'queued') && CANCELLABLE.includes(job.kind) && (
                  <button
                    className="btn-ghost h-9 shrink-0 text-[12px] hover:border-red-500/60 hover:text-red-300"
                    onClick={() => stop(job)}
                    title="Прервать задачу. Недособранный dlc.rpf будет удалён"
                  >
                    <Square size={13} fill="currentColor" />
                    Остановить
                  </button>
                )}
                {job.outputPath && job.status === 'done' && (
                  <button className="btn-ghost h-9 shrink-0 text-[12px]" onClick={() => open(job.outputPath!)}>
                    <FolderOpen size={15} />
                    Открыть папку
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function StatusPill({ job }: { job: Job }) {
  const cls = {
    queued: 'text-muted bg-white/5',
    running: 'text-amber-300 bg-amber-400/10',
    done: 'text-emerald-300 bg-emerald-400/10',
    error: 'text-red-300 bg-red-400/10',
    cancelled: 'text-zinc-400 bg-white/5'
  }[job.status]
  const Icon = { queued: Loader2, running: Loader2, done: CheckCircle2, error: AlertTriangle, cancelled: Ban }[job.status]
  return (
    <span className={clsx('flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium', cls)}>
      <Icon size={11} className={job.status === 'running' ? 'animate-spin' : undefined} />
      {STATUS_LABEL[job.status]}
    </span>
  )
}
