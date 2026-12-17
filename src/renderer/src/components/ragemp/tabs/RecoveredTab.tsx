import { useMemo, useState } from 'react'
import clsx from 'clsx'
import { FileJson, FolderOpen, ScrollText } from 'lucide-react'
import type { RmRecoveredFile } from '@shared/ragemp'
import { STATUS_LABEL, STATUS_TONE, useRageMp } from '../../../store/useRageMp'
import { formatKiB } from '../../../lib/format'
import { VirtualList } from '../VirtualList'

const COLS = 'grid grid-cols-[minmax(220px,1.4fr)_minmax(140px,1fr)_80px_140px_minmax(120px,1fr)_70px_90px]'

/** Recovered Files: результат последней выгрузки — только файлы, реально записанные и проверенные */
export function RecoveredTab() {
  const result = useRageMp((s) => s.decodeResult)
  const [q, setQ] = useState('')
  const [cat, setCat] = useState<string>('all')
  const list = useMemo(() => {
    const t = q.trim().toLowerCase()
    return (result?.recovered ?? []).filter((r) => (cat === 'all' || r.category === cat) && (!t || r.relativePath.toLowerCase().includes(t) || r.cacheName.includes(t)))
  }, [result, q, cat])
  const cats = useMemo(() => [...new Set((result?.recovered ?? []).map((r) => r.category))].sort(), [result])

  if (!result) return <div className="card-surface grid h-full place-items-center text-[12.5px] text-dim">No recovery run yet. Press &quot;Decode Supported&quot; or &quot;Export All&quot;.</div>

  return (
    <div className="card-surface flex h-full min-h-0 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-line px-4 py-2 font-mono text-[11px] leading-[1.6] text-zinc-300">
        <div>
          <span className="text-dim">output: </span>
          {result.outputDir}
          <button className="link-btn ml-2" onClick={() => window.clothStudio.files.openPath(result.outputDir)}>
            <FolderOpen size={11} className="inline" /> open
          </button>
        </div>
        <div>
          written <span className="text-emerald-300">{result.written}</span> · skipped {result.skipped} · failed <span className={result.failed ? 'text-red-300' : ''}>{result.failed}</span> · {formatKiB(result.bytes)}
          <button className="link-btn ml-3" onClick={() => window.clothStudio.files.openPath(result.manifestPath)}>
            <FileJson size={11} className="inline" /> manifest
          </button>
          <button className="link-btn ml-2" onClick={() => window.clothStudio.files.openPath(result.logPath)}>
            <ScrollText size={11} className="inline" /> log
          </button>
        </div>
        {result.warnings.slice(0, 5).map((w) => (
          <div key={w} className="text-amber-300">
            {w}
          </div>
        ))}
      </div>
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2 text-[11px] text-muted">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="filter…" className="h-6 w-48 rounded border border-line bg-elevated px-2 text-[11px] text-zinc-100 outline-none focus:border-accent" />
        <select value={cat} onChange={(e) => setCat(e.target.value)} className="h-6 rounded border border-line bg-elevated px-1 text-[11px] text-zinc-100 outline-none">
          <option value="all">all categories</option>
          {cats.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <span className="tabular-nums">{list.length}</span>
      </div>
      <VirtualList
        items={list}
        rowHeight={24}
        header={
          <div className={clsx(COLS, 'h-7 items-center border-b border-line bg-panel px-2 text-[10.5px] uppercase tracking-wider text-dim')}>
            <span>Output path</span>
            <span>Cache file</span>
            <span className="text-right">Size</span>
            <span>Status</span>
            <span>Type</span>
            <span>Verified</span>
            <span>Method</span>
          </div>
        }
        render={(r: RmRecoveredFile) => (
          <div className={clsx(COLS, 'h-full items-center border-b border-line/40 px-2 text-[11.5px] hover:bg-white/[0.03]')} onDoubleClick={() => window.clothStudio.files.openPath(r.outputPath.replace(/[\\/][^\\/]+$/, ''))}>
            <span className="truncate font-mono text-zinc-200" title={r.outputPath}>
              {r.relativePath}
              {r.duplicateOf && <span className="ml-1 text-dim">(= {r.duplicateOf})</span>}
            </span>
            <span className="truncate font-mono text-dim">{r.cacheName}</span>
            <span className="text-right tabular-nums text-zinc-500">{formatKiB(r.sizeBytes)}</span>
            <span className={clsx('truncate', STATUS_TONE[r.status])}>{STATUS_LABEL[r.status]}</span>
            <span className="truncate text-zinc-400">{r.detectedType}</span>
            <span className={r.verified ? 'text-emerald-300' : 'text-amber-300'}>{r.verified ? 'yes' : 'no'}</span>
            <span className="truncate text-zinc-500">{r.method}</span>
          </div>
        )}
      />
    </div>
  )
}
