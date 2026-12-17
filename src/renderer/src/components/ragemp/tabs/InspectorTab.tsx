import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { Loader2 } from 'lucide-react'
import { STATUS_LABEL, STATUS_TONE, useRageMp } from '../../../store/useRageMp'
import { formatInt, formatKiB } from '../../../lib/format'
import { LogConsole } from '../../archives/LogConsole'
import { CodeView } from '../CodeView'
import { StructureTree } from '../FileDetails'
import { HexViewer } from '../HexViewer'
import { SplitPane } from '../SplitPane'
import { VirtualList } from '../VirtualList'

type Sub = 'overview' | 'hex' | 'text' | 'structure' | 'log'

/** File Inspector: выбор файла слева, вкладки Overview / Hex / Text / Structure / Processing Log */
export function InspectorTab() {
  const s = useRageMp()
  const [sub, setSub] = useState<Sub>('overview')
  const [q, setQ] = useState('')
  const file = s.selectedId ? s.files.get(s.selectedId) ?? null : null
  const insp = s.inspection && file && s.inspection.file.id === file.id ? s.inspection : null
  const list = [...s.order].map((id) => s.files.get(id)!).filter((f) => f && (!q || f.cacheName.includes(q.toLowerCase()) || (f.originalPath ?? '').toLowerCase().includes(q.toLowerCase())))

  useEffect(() => {
    if (file && !insp && !s.inspecting) void s.loadInspection(file.id)
  }, [file?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <SplitPane
      id="inspector"
      defaultSize={300}
      min={220}
      first={
        <div className="card-surface flex h-full min-h-0 flex-col overflow-hidden">
          <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="find cache file…" className="h-6 w-full rounded border border-line bg-elevated px-2 font-mono text-[11px] text-zinc-100 outline-none focus:border-accent" />
          </div>
          <VirtualList
            items={list}
            rowHeight={22}
            onKeyNav={(d) => {
              const i = list.findIndex((f) => f.id === s.selectedId)
              const n = list[Math.max(0, Math.min(list.length - 1, i + d))]
              if (n) s.select(n.id)
            }}
            render={(f) => (
              <div onClick={() => s.select(f.id)} className={clsx('flex h-full items-center gap-2 px-2 font-mono text-[11px]', f.id === s.selectedId ? 'bg-accent-soft text-white' : 'text-zinc-300 hover:bg-white/[0.03]')}>
                <span className="truncate">{f.cacheName}</span>
                <span className="ml-auto shrink-0 text-dim">{formatKiB(f.sizeBytes)}</span>
              </div>
            )}
          />
        </div>
      }
      second={
        <div className="card-surface flex h-full min-h-0 flex-col overflow-hidden">
          {!file ? (
            <div className="grid flex-1 place-items-center text-[12.5px] text-dim">Pick a cached file to inspect (read-only).</div>
          ) : (
            <>
              <div className="flex h-9 shrink-0 items-center gap-1 border-b border-line px-2 text-[11.5px]">
                {(['overview', 'hex', 'text', 'structure', 'log'] as Sub[]).map((t) => (
                  <button key={t} onClick={() => setSub(t)} className={clsx('h-7 rounded-md px-3 capitalize', sub === t ? 'bg-accent-soft text-white' : 'text-zinc-400 hover:text-zinc-100')}>
                    {t === 'log' ? 'Processing Log' : t === 'text' ? 'Text Preview' : t === 'hex' ? 'Hex Viewer' : t}
                  </button>
                ))}
                <span className="ml-auto truncate font-mono text-[11px] text-muted">{file.cacheName}</span>
                {s.inspecting && <Loader2 size={12} className="animate-spin text-muted" />}
              </div>
              {sub === 'overview' && (
                <div className="min-h-0 flex-1 overflow-auto px-4 py-3 text-[11.5px]">
                  <table className="w-full border-collapse font-mono">
                    <tbody>
                      {(
                        [
                          ['File Name', file.cacheName],
                          ['Absolute Path', file.absPath],
                          ['Size', `${formatInt(file.sizeBytes)} bytes (${formatKiB(file.sizeBytes)})`],
                          ['SHA-256', file.sha256 ?? 'not computed'],
                          ['Detected Type', `${file.detection.label} (${file.detection.confidence}, ${file.detection.method})`],
                          ['Header Signature', file.header.replace(/(..)/g, '$1 ').trim()],
                          ['Entropy', `${file.entropy.toFixed(4)} bits/byte (bound for random data of this size: ${file.entropyMax.toFixed(4)})`],
                          ['Compression', file.compression],
                          ['Encryption Status', file.encryption],
                          ['Recovery Method', file.recoveryMethod ?? '—'],
                          ['Validation Result', file.outputPath ? (file.verified ? 'verified' : 'not verified') : 'not exported'],
                          ['Status', STATUS_LABEL[file.status]],
                          ['Status Detail', file.statusDetail],
                          ['Original Path', file.originalPath ? `${file.originalPath} (${file.pathSource})` : 'unknown'],
                          ['Output', file.outputPath ?? '—']
                        ] as [string, string][]
                      ).map(([k, v]) => (
                        <tr key={k} className="border-b border-line/40 align-top">
                          <td className="w-40 py-1 pr-3 text-dim">{k}</td>
                          <td className={clsx('select-text break-all py-1 text-zinc-200', k === 'Status' && STATUS_TONE[file.status])}>{v}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {insp?.diagnostics.map((d, i) => (
                    <div key={i} className="mt-2 rounded border border-amber-500/30 bg-amber-500/5 px-2 py-1 text-amber-200">
                      {d}
                    </div>
                  ))}
                </div>
              )}
              {sub === 'hex' && <HexViewer path={file.absPath} total={file.sizeBytes} />}
              {sub === 'text' &&
                (insp?.textPreview != null ? (
                  <>
                    {insp.textTruncated && <div className="shrink-0 border-b border-line px-3 py-1 text-[11px] text-amber-300">Showing the first 256 KiB.</div>}
                    <CodeView text={insp.textPreview} format={file.detection.format} />
                  </>
                ) : (
                  <div className="grid flex-1 place-items-center text-[12px] text-dim">{file.sensitive ? 'Sensitive storage — preview disabled.' : 'Not a text file (or unrecognized bytes). See Hex Viewer → strings.'}</div>
                ))}
              {sub === 'structure' && <div className="min-h-0 flex-1 overflow-auto px-4 py-3 text-[11.5px]">{insp ? <StructureTree nodes={insp.structure} /> : <span className="text-dim">loading…</span>}</div>}
              {sub === 'log' && <LogConsole sourcePrefix="ragemp" match={file.cacheName} />}
            </>
          )}
        </div>
      }
    />
  )
}
