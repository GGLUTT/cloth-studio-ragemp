import clsx from 'clsx'
import { FolderOpen, Loader2, ScanSearch, Wand2 } from 'lucide-react'
import type { RmFile } from '@shared/ragemp'
import { STATUS_LABEL, STATUS_TONE, useRageMp } from '../../store/useRageMp'
import { formatInt, formatKiB } from '../../lib/format'

function Row({ k, v, mono = true, cls }: { k: string; v: React.ReactNode; mono?: boolean; cls?: string }) {
  return (
    <div className="flex gap-2 leading-[1.6]">
      <span className="w-28 shrink-0 text-dim">{k}</span>
      <span className={clsx('min-w-0 flex-1 break-all', mono && 'font-mono', cls)}>{v}</span>
    </div>
  )
}

/** Правая панель сканера: метаданные файла, статус, диагностика и действия */
export function FileDetails({ file }: { file: RmFile | null }) {
  const inspection = useRageMp((s) => s.inspection)
  const inspecting = useRageMp((s) => s.inspecting)
  const decodeJobId = useRageMp((s) => s.decodeJobId)
  const { setTab, decode } = useRageMp.getState()

  if (!file) return <div className="grid h-full place-items-center text-[12.5px] text-dim">Select a file to see details</div>
  const insp = inspection?.file.id === file.id ? inspection : null
  const date = (t: number): string => (t ? new Date(t).toLocaleString() : '—')

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-line px-4 py-3 text-[11.5px] text-zinc-300">
        <div className="mb-1 flex items-center gap-2">
          <span className="truncate font-mono text-[12.5px] text-white">{file.cacheName}</span>
          <span className={clsx('rounded bg-elevated px-1.5 text-[10.5px]', STATUS_TONE[file.status])}>{STATUS_LABEL[file.status]}</span>
        </div>
        <Row k="Path" v={file.absPath} />
        <Row k="Size" v={`${formatInt(file.sizeBytes)} bytes (${formatKiB(file.sizeBytes)})`} />
        <Row k="Created" v={date(file.createdAt)} mono={false} />
        <Row k="Modified" v={date(file.modifiedAt)} mono={false} />
        <Row k="SHA-256" v={file.sha256 ?? <span className="text-dim">not computed yet</span>} />
        <Row k="Detected" v={`${file.detection.label} · ${file.detection.confidence} · ${file.detection.method}${file.detection.details ? ' · ' + file.detection.details : ''}`} mono={false} />
        <Row k="Header" v={file.header.replace(/(..)/g, '$1 ').trim()} />
        <Row k="Entropy" v={`${file.entropy.toFixed(3)} bits/byte (random-data bound ${file.entropyMax.toFixed(3)}) · printable ${(file.printableRatio * 100).toFixed(0)}%`} mono={false} />
        <Row k="Compression" v={file.compression} mono={false} />
        <Row k="Encryption" v={file.encryption} mono={false} cls={file.encryption === 'suspected' ? 'text-amber-300' : undefined} />
        <Row k="Category" v={file.category} mono={false} />
        <Row k="Original path" v={file.originalPath ? `${file.originalPath} (${file.pathSource})` : <span className="text-dim">unknown — will go to unmapped/</span>} />
        <Row k="Recovery" v={file.recoveryMethod ?? '—'} mono={false} />
        <Row k="Validation" v={file.outputPath ? (file.verified ? <span className="text-emerald-300">verified</span> : <span className="text-amber-300">not verified</span>) : '—'} mono={false} />
        {file.outputPath && <Row k="Output" v={file.outputPath} />}
        <div className="mt-1 text-muted">{file.statusDetail}</div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        <button className="btn-ghost h-8 text-[11.5px]" onClick={() => setTab('inspector')}>
          <ScanSearch size={13} /> Inspect
        </button>
        <button className="btn-ghost h-8 text-[11.5px]" disabled={!!decodeJobId || file.sensitive} onClick={() => decode([file.id])} title="Run the recovery pipeline for this file only">
          <Wand2 size={13} /> Decode this file
        </button>
        {file.outputPath && (
          <button className="btn-ghost h-8 text-[11.5px]" onClick={() => window.clothStudio.files.openPath(file.outputPath!.replace(/[\\/][^\\/]+$/, ''))}>
            <FolderOpen size={13} /> Open output folder
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-4 py-3 text-[11.5px]">
        {inspecting && !insp && (
          <div className="flex items-center gap-2 text-muted">
            <Loader2 size={13} className="animate-spin" /> inspecting…
          </div>
        )}
        {insp && (
          <>
            {insp.diagnostics.length > 0 && (
              <div className="mb-3 space-y-1">
                {insp.diagnostics.map((d, i) => (
                  <div key={i} className="rounded border border-amber-500/30 bg-amber-500/5 px-2 py-1 text-amber-200">
                    {d}
                  </div>
                ))}
              </div>
            )}
            <StructureTree nodes={insp.structure} />
            {insp.textPreview != null && (
              <pre className="mt-3 max-h-64 select-text overflow-auto rounded border border-line bg-[#0b0b0d] p-2 font-mono text-[11px] text-zinc-300">
                {insp.textPreview.slice(0, 4000)}
                {(insp.textTruncated || insp.textPreview.length > 4000) && '\n…'}
              </pre>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export function StructureTree({ nodes, depth = 0 }: { nodes: { name: string; value?: string; children?: { name: string; value?: string; children?: unknown[] }[] }[]; depth?: number }) {
  return (
    <div className={clsx(depth > 0 && 'ml-3 border-l border-line/60 pl-2')}>
      {nodes.map((n, i) => (
        <div key={i} className="leading-[1.6]">
          <span className={depth === 0 ? 'font-semibold text-zinc-100' : 'text-zinc-300'}>{n.name}</span>
          {n.value != null && <span className="ml-2 break-all font-mono text-zinc-400">{n.value}</span>}
          {n.children && n.children.length > 0 && <StructureTree nodes={n.children as never} depth={depth + 1} />}
        </div>
      ))}
    </div>
  )
}
