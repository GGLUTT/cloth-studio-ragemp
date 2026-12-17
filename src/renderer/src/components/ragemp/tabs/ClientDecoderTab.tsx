import { useEffect, useMemo, useState } from 'react'
import clsx from 'clsx'
import { Download, FileCode2, Loader2, RefreshCw, Server, ShieldCheck, Wand2 } from 'lucide-react'
import type { RmFile, RmFormatId } from '@shared/ragemp'
import { filteredFiles, STATUS_LABEL, STATUS_TONE, useRageMp } from '../../../store/useRageMp'
import { useApp } from '../../../store/useApp'
import { cleanError } from '../../../hooks/useBuildDlc'
import { formatKiB } from '../../../lib/format'
import { CodeView } from '../CodeView'
import { SplitPane } from '../SplitPane'
import { VirtualList } from '../VirtualList'
import { DisableListDialog } from '../DisableListDialog'

type Cat = { id: string; label: string; formats: RmFormatId[] }
const CATS: Cat[] = [
  { id: 'js', label: 'JavaScript', formats: ['javascript'] },
  { id: 'ts', label: 'TypeScript', formats: ['typescript'] },
  { id: 'html', label: 'HTML', formats: ['html'] },
  { id: 'css', label: 'CSS', formats: ['css'] },
  { id: 'json', label: 'JSON', formats: ['json'] },
  { id: 'xml', label: 'XML', formats: ['xml', 'svg', 'text'] },
  { id: 'img', label: 'Images', formats: ['png', 'jpeg', 'webp', 'gif', 'bmp', 'ico', 'dds'] },
  { id: 'font', label: 'Fonts', formats: ['ttf', 'otf', 'woff', 'woff2'] },
  { id: 'bin', label: 'Binary Resources', formats: ['rpf', 'rsc7', 'pso', 'zip', 'gzip', 'zlib', 'zstd', 'lz4', '7z', 'rar', 'ogg', 'mp3', 'wav', 'mp4', 'pdf'] },
  { id: 'unknown', label: 'Unknown', formats: ['unknown'] }
]

const TEXT: RmFormatId[] = ['javascript', 'typescript', 'html', 'css', 'json', 'xml', 'svg', 'text']

/** Client Decoder: категории клиентских ресурсов, просмотр текста с подсветкой, выгрузка; режим «Server source» — исходники своего сервера */
export function ClientDecoderTab() {
  const [mode, setMode] = useState<'cache' | 'server'>('cache')
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-2 flex shrink-0 items-center gap-1 text-[11.5px]">
        {(['cache', 'server'] as const).map((m) => (
          <button key={m} onClick={() => setMode(m)} className={clsx('h-8 rounded-lg border px-3', mode === m ? 'border-accent/60 bg-accent-soft text-white' : 'border-line bg-elevated text-zinc-300 hover:border-zinc-600')}>
            {m === 'cache' ? 'From cache' : 'From my server source (authorized)'}
          </button>
        ))}
      </div>
      {mode === 'cache' ? <CacheMode /> : <ServerMode />}
    </div>
  )
}

function CacheMode() {
  const s = useRageMp()
  const [cat, setCat] = useState<string>('js')
  const [text, setText] = useState<{ path: string; text: string; truncated: boolean; format: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const toast = useApp((st) => st.toast)

  const counts = useMemo(() => {
    const m = new Map<string, number>()
    for (const f of s.files.values()) {
      const c = CATS.find((x) => x.formats.includes(f.detection.format))
      if (c) m.set(c.id, (m.get(c.id) ?? 0) + 1)
    }
    return m
  }, [s.files])
  const active = CATS.find((c) => c.id === cat)!
  const list = useMemo(() => filteredFiles({ files: s.files, order: s.order, filter: { ...s.filter, status: 'all', format: 'all', category: 'all' } }, (f) => active.formats.includes(f.detection.format)), [s.files, s.order, s.filter, active])
  const selected = s.selectedId ? s.files.get(s.selectedId) ?? null : null

  useEffect(() => {
    setText(null)
    if (!selected || selected.sensitive) return
    const path = selected.outputPath ?? (TEXT.includes(selected.detection.format) ? selected.absPath : null)
    if (!path) return
    setLoading(true)
    window.clothStudio.ragemp
      .readText(path)
      .then((r) => r && setText({ path, text: r.text, truncated: r.truncated, format: selected.detection.format }))
      .catch((e) => toast(cleanError(e), 'error'))
      .finally(() => setLoading(false))
  }, [selected?.id, selected?.outputPath]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <SplitPane
      id="client"
      defaultSize={560}
      min={380}
      first={
        <div className="flex h-full min-h-0 gap-2">
          <div className="card-surface w-40 shrink-0 overflow-auto py-1">
            {CATS.map((c) => (
              <button
                key={c.id}
                onClick={() => setCat(c.id)}
                className={clsx('flex w-full items-center justify-between px-3 py-1.5 text-[11.5px]', cat === c.id ? 'bg-accent-soft text-white' : 'text-zinc-300 hover:bg-white/[0.03]')}
              >
                <span>{c.label}</span>
                <span className="tabular-nums text-dim">{counts.get(c.id) ?? 0}</span>
              </button>
            ))}
          </div>
          <div className="card-surface flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2 text-[11px] text-muted">
              <input type="checkbox" className="accent-accent" checked={list.length > 0 && list.every((f) => s.checked.has(f.id))} onChange={(e) => s.checkMany(list.map((f) => f.id), e.target.checked)} title="Select all in category" />
              <input value={s.filter.search} onChange={(e) => s.setFilter({ search: e.target.value })} placeholder="search…" className="h-6 w-40 rounded border border-line bg-elevated px-2 text-[11px] text-zinc-100 outline-none focus:border-accent" />
              <span className="tabular-nums">{list.length}</span>
              <span className="flex-1" />
              <button className="link-btn flex items-center gap-1" disabled={!!s.decodeJobId || list.length === 0} onClick={() => s.decode(list.map((f) => f.id))} title="Decode and export every file in this category">
                <Wand2 size={12} /> decode category
              </button>
              <button className="link-btn flex items-center gap-1" disabled={!!s.decodeJobId || s.checked.size === 0} onClick={() => s.decode('checked')}>
                <Download size={12} /> export selected ({s.checked.size})
              </button>
            </div>
            <VirtualList
              items={list}
              rowHeight={24}
              render={(f: RmFile) => (
                <div onClick={() => s.select(f.id)} className={clsx('flex h-full items-center gap-2 border-b border-line/40 px-2 text-[11.5px]', f.id === s.selectedId ? 'bg-accent-soft' : 'hover:bg-white/[0.03]')}>
                  <input type="checkbox" className="accent-accent" checked={s.checked.has(f.id)} onChange={() => s.toggleCheck(f.id)} onClick={(e) => e.stopPropagation()} />
                  <span className="w-44 truncate font-mono text-zinc-200">{f.cacheName}</span>
                  <span className="w-16 text-right tabular-nums text-zinc-500">{formatKiB(f.sizeBytes)}</span>
                  <span className={clsx('w-36 truncate', STATUS_TONE[f.status])}>{STATUS_LABEL[f.status]}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-dim">{f.originalPath ?? f.detection.label}</span>
                </div>
              )}
            />
          </div>
        </div>
      }
      second={
        <div className="card-surface flex h-full min-h-0 flex-col overflow-hidden">
          <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3 text-[11px] text-muted">
            <FileCode2 size={12} />
            {selected ? (
              <>
                <span className="truncate font-mono text-zinc-200">{selected.originalPath ?? selected.cacheName}</span>
                <span className="text-dim">· {selected.detection.label}</span>
                {text?.truncated && <span className="text-amber-300">· truncated to 1 MiB</span>}
                {selected.outputPath && <span className="text-emerald-300">· from recovered output</span>}
              </>
            ) : (
              'Select a file to preview'
            )}
            {loading && <Loader2 size={12} className="ml-auto animate-spin" />}
          </div>
          {text ? (
            <CodeView text={text.text} format={text.format} />
          ) : (
            <div className="grid flex-1 place-items-center px-6 text-center text-[12px] text-dim">
              {selected
                ? selected.sensitive
                  ? 'Sensitive client storage — preview disabled.'
                  : selected.detection.format === 'unknown'
                    ? 'Opaque content: nothing to preview. Use File Inspector for hex and statistics.'
                    : TEXT.includes(selected.detection.format)
                      ? 'Not readable as text.'
                      : 'Binary resource — decode/export it, then open it from Recovered Files.'
                : 'Preview shows recognized text files directly from the cache; scripts are never executed.'}
            </div>
          )}
        </div>
      }
    />
  )
}

function ServerMode() {
  const s = useRageMp()
  const toast = useApp((st) => st.toast)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [dialog, setDialog] = useState(false)
  const [q, setQ] = useState('')
  useEffect(() => {
    if (s.settings.serverDir && !s.server && !s.serverLoading) void s.loadServer()
  }, [s.settings.serverDir]) // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMemo(() => {
    const t = q.trim().toLowerCase()
    return (s.server?.files ?? []).filter((f) => !t || f.relativePath.toLowerCase().includes(t))
  }, [s.server, q])

  const exportSel = async (): Promise<void> => {
    try {
      const job = await window.clothStudio.ragemp.exportSource(s.settings.serverDir, s.settings.outDir, [...checked])
      useApp.getState().upsertJob(job)
      toast(`Exporting ${checked.size} source files — progress in the status bar`)
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  if (!s.settings.serverDir) {
    return (
      <div className="card-surface grid flex-1 place-items-center text-center text-[12.5px] text-muted">
        <div>
          <div>Select your own RAGE MP server folder (server-files with client_packages and conf.json).</div>
          <div className="mt-1 text-dim">Original files are exported directly; the client cache is never decrypted for this.</div>
          <button className="btn-primary mt-4 h-9 text-[12px]" onClick={s.pickServerDir}>
            <Server size={14} /> Select server folder
          </button>
        </div>
      </div>
    )
  }
  const p = s.server
  return (
    <div className="card-surface flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-line px-3 py-2 font-mono text-[11px] leading-[1.6] text-zinc-300">
        <div>
          <span className="text-dim">server: </span>
          {s.settings.serverDir}
          <button className="link-btn ml-2" onClick={s.pickServerDir}>
            change
          </button>
          <button className="link-btn ml-2" onClick={s.loadServer}>
            <RefreshCw size={11} className="inline" /> reload
          </button>
        </div>
        {p && (
          <>
            <div>
              <span className="text-dim">client_packages: </span>
              {p.clientPackagesDir ?? <span className="text-red-300">not found</span>} · <span className="text-dim">conf.json: </span>
              {p.confPath ?? <span className="text-amber-300">not found</span>} · <span className="text-dim">dlcpacks: </span>
              {p.hasDlcpacks ? 'yes' : 'no'}
            </div>
            <div>
              <span className="text-dim">DISABLE_ENCRYPTION_LIST: </span>
              {p.disableListExists ? `${p.disableList.length} entries` : 'absent'} · <span className="text-dim">cache correlation: </span>
              {p.nameProbe ? `${p.nameProbe.matches} names match ${p.nameProbe.variant}` : s.scanRoot ? 'no cache name derives from a path hash' : 'scan a cache first'}
              {' · '}
              <span className="text-dim">content matches: </span>
              {p.files.filter((f) => f.cacheMatch).length}
            </div>
            {p.warnings.map((w) => (
              <div key={w} className="text-amber-300">
                {w}
              </div>
            ))}
          </>
        )}
      </div>
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2 text-[11px] text-muted">
        <input type="checkbox" className="accent-accent" checked={list.length > 0 && list.every((f) => checked.has(f.relativePath))} onChange={(e) => setChecked(e.target.checked ? new Set(list.map((f) => f.relativePath)) : new Set())} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="filter path…" className="h-6 w-48 rounded border border-line bg-elevated px-2 text-[11px] text-zinc-100 outline-none focus:border-accent" />
        <span className="tabular-nums">{list.length}</span>
        {s.serverLoading && <Loader2 size={12} className="animate-spin" />}
        <span className="flex-1" />
        <button className="link-btn flex items-center gap-1" disabled={checked.size === 0} onClick={() => setDialog(true)} title="Prepare client_packages/DISABLE_ENCRYPTION_LIST for the selected files (preview + backup before writing)">
          <ShieldCheck size={12} /> DISABLE_ENCRYPTION_LIST ({checked.size})
        </button>
        <button className="link-btn flex items-center gap-1" disabled={checked.size === 0} onClick={exportSel}>
          <Download size={12} /> export selected source ({checked.size})
        </button>
      </div>
      <VirtualList
        items={list}
        rowHeight={24}
        render={(f) => (
          <div className="flex h-full items-center gap-2 border-b border-line/40 px-2 text-[11.5px] hover:bg-white/[0.03]">
            <input
              type="checkbox"
              className="accent-accent"
              checked={checked.has(f.relativePath)}
              onChange={() =>
                setChecked((c) => {
                  const n = new Set(c)
                  n.has(f.relativePath) ? n.delete(f.relativePath) : n.add(f.relativePath)
                  return n
                })
              }
            />
            <span className="min-w-0 flex-1 truncate font-mono text-zinc-200" title={f.absPath}>
              {f.relativePath}
            </span>
            <span className="w-16 text-right tabular-nums text-zinc-500">{formatKiB(f.sizeBytes)}</span>
            <span className="w-32 truncate text-zinc-400">{f.detection.label}</span>
            <span className="w-24 text-[10.5px]">{f.listed ? <span className="text-emerald-300">unencrypted ✓</span> : <span className="text-dim">encrypted</span>}</span>
            <span className="w-40 truncate font-mono text-[10.5px] text-dim" title="cache file with identical content / derived name">
              {f.cacheMatch ? `= ${f.cacheMatch.slice(0, 10)}…` : f.nameMatch ? `≈ ${f.nameMatch.slice(0, 10)}…` : ''}
            </span>
          </div>
        )}
      />
      {dialog && <DisableListDialog serverDir={s.settings.serverDir} paths={[...checked]} onClose={() => { setDialog(false); void s.loadServer() }} />}
    </div>
  )
}
