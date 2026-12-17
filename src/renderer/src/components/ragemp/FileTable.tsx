import { useMemo } from 'react'
import clsx from 'clsx'
import { Lock, ShieldAlert } from 'lucide-react'
import type { RmFile } from '@shared/ragemp'
import { STATUS_LABEL, STATUS_TONE, useRageMp } from '../../store/useRageMp'
import { formatKiB } from '../../lib/format'
import { VirtualList } from './VirtualList'

const ROW = 26

const COLS = 'grid grid-cols-[28px_minmax(180px,1.3fr)_84px_minmax(120px,1fr)_60px_72px_72px_minmax(140px,1fr)_minmax(120px,1fr)] gap-x-2'

/** Таблица файлов кэша (виртуализированная): чекбокс, имя, размер, тип, уверенность, сжатие, шифрование, статус, путь */
export function FileTable({ files, emptyHint }: { files: RmFile[]; emptyHint?: string }) {
  const selectedId = useRageMp((s) => s.selectedId)
  const checked = useRageMp((s) => s.checked)
  const { select, toggleCheck, checkMany } = useRageMp.getState()
  const allChecked = useMemo(() => files.length > 0 && files.every((f) => checked.has(f.id)), [files, checked])

  const header = (
    <div className={clsx(COLS, 'h-7 items-center border-b border-line bg-panel px-2 text-[10.5px] uppercase tracking-wider text-dim')}>
      <input type="checkbox" className="accent-accent" checked={allChecked} onChange={(e) => checkMany(files.map((f) => f.id), e.target.checked)} title="Check all visible" />
      <span>Cache file</span>
      <span className="text-right">Size</span>
      <span>Detected</span>
      <span>Conf.</span>
      <span>Compr.</span>
      <span>Encr.</span>
      <span>Status</span>
      <span>Path</span>
    </div>
  )

  if (files.length === 0) return <div className="grid h-full place-items-center px-6 text-center text-[12.5px] text-dim">{emptyHint ?? 'No files match.'}</div>

  return (
    <VirtualList
      items={files}
      rowHeight={ROW}
      header={header}
      onKeyNav={(d) => {
        const i = files.findIndex((f) => f.id === selectedId)
        const n = files[Math.max(0, Math.min(files.length - 1, i + d))]
        if (n) select(n.id)
      }}
      render={(f) => (
        <div
          onClick={() => select(f.id)}
          className={clsx(COLS, 'h-full cursor-default items-center border-b border-line/50 px-2 text-[11.5px]', f.id === selectedId ? 'bg-accent-soft' : 'hover:bg-white/[0.03]')}
        >
          <input type="checkbox" className="accent-accent" checked={checked.has(f.id)} onChange={() => toggleCheck(f.id)} onClick={(e) => e.stopPropagation()} />
          <span className="flex min-w-0 items-center gap-1.5 font-mono">
            <span className={clsx('truncate', f.id === selectedId ? 'text-white' : 'text-zinc-200')} title={f.absPath}>
              {f.cacheName}
            </span>
            {f.sensitive && <ShieldAlert size={11} className="shrink-0 text-fuchsia-300" />}
            {f.encryption === 'suspected' && <Lock size={11} className="shrink-0 text-amber-300/80" />}
          </span>
          <span className="text-right tabular-nums text-zinc-400">{formatKiB(f.sizeBytes)}</span>
          <span className="truncate text-zinc-300" title={f.detection.details}>
            {f.detection.label}
          </span>
          <span className={clsx('text-[10.5px]', f.detection.confidence === 'exact' || f.detection.confidence === 'high' ? 'text-emerald-300/80' : f.detection.confidence === 'medium' ? 'text-amber-300/80' : 'text-dim')}>
            {f.detection.format === 'unknown' ? '—' : f.detection.confidence}
          </span>
          <span className="text-zinc-400">{f.compression === 'none' ? '—' : f.compression}</span>
          <span className={clsx(f.encryption === 'suspected' ? 'text-amber-300' : f.encryption === 'confirmed' ? 'text-red-300' : 'text-zinc-500')}>{f.encryption === 'none' ? '—' : f.encryption}</span>
          <span className={clsx('truncate', STATUS_TONE[f.status])} title={f.statusDetail}>
            {STATUS_LABEL[f.status]}
          </span>
          <span className="truncate font-mono text-[11px] text-dim" title={f.originalPath ?? ''}>
            {f.originalPath ?? (f.outputPath ? f.outputPath.split(/[\\/]/).slice(-2).join('/') : '')}
          </span>
        </div>
      )}
    />
  )
}
