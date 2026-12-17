import { useEffect, useMemo, useState } from 'react'
import clsx from 'clsx'
import { Box, Download, FolderOpen, Image, Loader2, LayoutGrid, Lock, Package, PackagePlus, Wand2 } from 'lucide-react'
import type { ArchiveEntry } from '@shared/types'
import type { RmFile, RmRpfInfo } from '@shared/ragemp'
import { STATUS_LABEL, STATUS_TONE, useRageMp } from '../../../store/useRageMp'
import { useApp } from '../../../store/useApp'
import { rescanCatalog } from '../../../hooks/useCatalogActions'
import { cleanError } from '../../../hooks/useBuildDlc'
import { formatKiB } from '../../../lib/format'
import { SplitPane } from '../SplitPane'
import { VirtualList } from '../VirtualList'

interface DlcItem {
  key: string
  label: string
  path: string
  sizeBytes: number
  source: 'cache' | 'recovered'
  file?: RmFile
  /** папка с dlc.rpf (для подключения к каталогу) */
  folder: string | null
}

/**
 * DLC Recovery: RPF-архивы из кэша и восстановленные dlc.rpf; структура через движок (CodeWalker),
 * выборочная выгрузка файлов из архива, интеграция с каталогом Cloth Studio.
 */
export function DlcRecoveryTab() {
  const s = useRageMp()
  const engine = useApp((st) => st.engine)
  const [sel, setSel] = useState<string | null>(null)
  const [checked, setChecked] = useState<Set<string>>(new Set())

  const items = useMemo<DlcItem[]>(() => {
    const out: DlcItem[] = []
    const seen = new Set<string>()
    for (const f of s.files.values()) {
      if (f.detection.format !== 'rpf') continue
      const folder = f.outputPath && /dlc\.rpf$/i.test(f.outputPath) ? f.outputPath.replace(/[\\/][^\\/]+$/, '') : null
      out.push({ key: f.id, label: f.originalPath ?? f.cacheName, path: f.outputPath ?? f.absPath, sizeBytes: f.sizeBytes, source: 'cache', file: f, folder })
      if (f.outputPath) seen.add(f.outputPath.toLowerCase())
    }
    for (const r of s.decodeResult?.recovered ?? []) {
      if (!/\.rpf$/i.test(r.relativePath) || seen.has(r.outputPath.toLowerCase())) continue
      out.push({ key: 'rec:' + r.outputPath, label: r.relativePath, path: r.outputPath, sizeBytes: r.sizeBytes, source: 'recovered', folder: /dlc\.rpf$/i.test(r.outputPath) ? r.outputPath.replace(/[\\/][^\\/]+$/, '') : null })
    }
    return out
  }, [s.files, s.decodeResult])
  const current = items.find((i) => i.key === sel) ?? null

  return (
    <SplitPane
      id="dlc"
      defaultSize={520}
      min={360}
      first={
        <div className="card-surface flex h-full min-h-0 flex-col overflow-hidden">
          <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2 text-[11px] text-muted">
            <input type="checkbox" className="accent-accent" checked={items.length > 0 && items.every((i) => checked.has(i.key))} onChange={(e) => setChecked(e.target.checked ? new Set(items.map((i) => i.key)) : new Set())} />
            <Package size={12} /> <span className="tabular-nums">{items.length} archives</span>
            <span className="flex-1" />
            <button
              className="link-btn flex items-center gap-1"
              disabled={!!s.decodeJobId || ![...checked].some((k) => items.find((i) => i.key === k)?.file)}
              onClick={() => s.decode(items.filter((i) => checked.has(i.key) && i.file).map((i) => i.file!.id))}
              title="Copy checked cache archives to the output folder with table verification"
            >
              <Wand2 size={12} /> recover checked
            </button>
          </div>
          {items.length === 0 ? (
            <div className="grid flex-1 place-items-center px-6 text-center text-[12px] text-dim">
              No RPF archives found yet. In a RAGE MP 1.1 cache the dlc.rpf files are usually encrypted and show up as &quot;Encrypted — Key Required&quot; instead; use the Archives module for packs you own.
            </div>
          ) : (
            <VirtualList
              items={items}
              rowHeight={26}
              render={(i) => (
                <div onClick={() => setSel(i.key)} className={clsx('flex h-full items-center gap-2 border-b border-line/40 px-2 text-[11.5px]', i.key === sel ? 'bg-accent-soft' : 'hover:bg-white/[0.03]')}>
                  <input
                    type="checkbox"
                    className="accent-accent"
                    checked={checked.has(i.key)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() =>
                      setChecked((c) => {
                        const n = new Set(c)
                        n.has(i.key) ? n.delete(i.key) : n.add(i.key)
                        return n
                      })
                    }
                  />
                  <Package size={13} className={i.source === 'recovered' ? 'text-emerald-300' : 'text-accent'} />
                  <span className="min-w-0 flex-1 truncate font-mono text-zinc-200" title={i.path}>
                    {i.label}
                  </span>
                  <span className="w-20 text-right tabular-nums text-zinc-500">{formatKiB(i.sizeBytes)}</span>
                  <span className={clsx('w-40 truncate', i.file ? STATUS_TONE[i.file.status] : 'text-emerald-300')}>{i.file ? STATUS_LABEL[i.file.status] : 'recovered output'}</span>
                </div>
              )}
            />
          )}
        </div>
      }
      second={<div className="card-surface h-full min-h-0 overflow-hidden">{current ? <ArchivePanel item={current} native={engine?.mode === 'native'} /> : <div className="grid h-full place-items-center text-[12.5px] text-dim">Select an archive</div>}</div>}
    />
  )
}

function ArchivePanel({ item, native }: { item: DlcItem; native: boolean }) {
  const [info, setInfo] = useState<RmRpfInfo | null>(null)
  const [entries, setEntries] = useState<ArchiveEntry[] | { error: string } | 'loading'>('loading')
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [q, setQ] = useState('')
  const s = useRageMp()
  const app = useApp()
  const toast = app.toast

  useEffect(() => {
    setInfo(null)
    setEntries('loading')
    setChecked(new Set())
    window.clothStudio.ragemp.rpfInfo(item.path).then(setInfo).catch((e) => toast(cleanError(e), 'error'))
    window.clothStudio.archive
      .entries(item.path, '')
      .then(setEntries)
      .catch((e) => setEntries({ error: cleanError(e) }))
  }, [item.path, toast])

  const list = useMemo(() => {
    if (!Array.isArray(entries)) return []
    const t = q.trim().toLowerCase()
    return t ? entries.filter((e) => e.path.toLowerCase().includes(t)) : entries
  }, [entries, q])

  const exportInner = async (all: boolean): Promise<void> => {
    if (!Array.isArray(entries)) return
    const picked = all ? entries : entries.filter((e) => checked.has(e.path))
    if (picked.length === 0) return toast('Nothing selected', 'error')
    const name = item.label.split(/[\\/]/).slice(-2).join('_').replace(/[^a-z0-9_.-]+/gi, '_')
    try {
      const job = await window.clothStudio.archive.export({
        items: picked.map((e) => ({ diskPath: item.path, innerPath: e.path, saveAs: e.path.replace(/\//g, '__') })),
        outputDir: `${s.settings.outDir || ''}${s.settings.outDir ? '\\' : ''}dlc\\extracted\\${name}`,
        verifyHash: true
      })
      app.upsertJob(job)
      toast(`Extracting ${picked.length} files — progress in the status bar`)
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  const folderName = item.folder ? item.folder.split(/[\\/]/).pop()!.toLowerCase() : ''
  const packItems = useMemo(() => {
    if (!folderName || !app.catalog) return { clothing: [], vehicles: [] }
    return {
      clothing: app.catalog.clothing.filter((c) => c.sourcePack.toLowerCase().includes(folderName)),
      vehicles: app.catalog.vehicles.filter((v) => v.sourcePack.toLowerCase().includes(folderName))
    }
  }, [folderName, app.catalog])
  const connected = !!item.folder && (app.catalog != null) && (packItems.clothing.length + packItems.vehicles.length > 0)

  const connect = async (): Promise<void> => {
    if (!item.folder) return
    try {
      const cfg = await window.clothStudio.settings.get()
      if (!cfg.dlcDirs.includes(item.folder)) await window.clothStudio.settings.set({ dlcDirs: [...cfg.dlcDirs, item.folder] })
      await rescanCatalog()
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }
  const goCatalog = (): void => {
    app.setSearch(folderName)
    app.setSlot('all')
    app.setGender('all')
    app.setView('catalog')
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-line px-4 py-3 font-mono text-[11.5px] leading-[1.6] text-zinc-300">
        <div className="text-white">{item.label}</div>
        <div className="break-all text-dim">{item.path}</div>
        {info && (
          <div>
            RPF v{info.version || '?'} · {info.encryption.toUpperCase()}
            {(info.encryption === 'aes' || info.encryption === 'ng') && <Lock size={11} className="ml-1 inline text-amber-300" />} · entries {info.entryCount} · {info.tocParsed ? `${info.files} files / ${info.dirs} dirs (table parsed)` : 'table not parsed in Node'}
            {info.error && <span className="text-red-300"> · {info.error}</span>}
          </div>
        )}
        {item.file && <div className={STATUS_TONE[item.file.status]}>{STATUS_LABEL[item.file.status]} · {item.file.statusDetail}</div>}
        {!native && <div className="text-amber-300">Engine is in demo mode: archive contents and inner-file extraction need ClothStudio.Engine.</div>}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        {item.file && !item.file.outputPath && (
          <button className="btn-ghost h-8 text-[11.5px]" disabled={!!s.decodeJobId} onClick={() => s.decode([item.file!.id])}>
            <Download size={13} /> Recover archive
          </button>
        )}
        {item.folder && (
          <button className="btn-ghost h-8 text-[11.5px]" onClick={() => window.clothStudio.files.openPath(item.folder!)}>
            <FolderOpen size={13} /> Open folder
          </button>
        )}
        <button className="btn-ghost h-8 text-[11.5px]" disabled={!item.folder} title={item.folder ? 'Connect this pack folder to the Cloth Studio catalog' : 'Recover the archive as dlc.rpf first'} onClick={connected ? goCatalog : connect}>
          <LayoutGrid size={13} /> {connected ? 'Open in Catalog' : 'Connect to Catalog'}
        </button>
        <button className="btn-ghost h-8 text-[11.5px]" disabled={packItems.clothing.length + packItems.vehicles.length === 0} onClick={() => app.open3d((packItems.clothing[0] ?? packItems.vehicles[0]).id)}>
          <Box size={13} /> Preview Model
        </button>
        <button className="btn-ghost h-8 text-[11.5px]" disabled={packItems.clothing.length === 0} onClick={goCatalog} title="Textures of this pack are inspected in the catalog cards">
          <Image size={13} /> Inspect Texture
        </button>
        <button className="btn-ghost h-8 text-[11.5px]" disabled={packItems.clothing.length === 0} onClick={() => { app.addMany(packItems.clothing.map((c) => c.id)); toast(`Added ${packItems.clothing.length} items to My Pack`, 'success') }}>
          <PackagePlus size={13} /> Add to My Pack{packItems.clothing.length ? ` (${packItems.clothing.length})` : ''}
        </button>
      </div>
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3 text-[11px] text-muted">
        <span className="font-semibold uppercase tracking-wider">Files</span>
        {Array.isArray(entries) && <span className="tabular-nums">{list.length}</span>}
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="filter…" className="h-6 w-40 rounded border border-line bg-elevated px-2 text-[11px] text-zinc-100 outline-none focus:border-accent" />
        <span className="flex-1" />
        <button className="link-btn" disabled={!Array.isArray(entries) || checked.size === 0} onClick={() => exportInner(false)}>
          export selected ({checked.size})
        </button>
        <button className="link-btn" disabled={!Array.isArray(entries) || entries.length === 0} onClick={() => exportInner(true)}>
          export all
        </button>
      </div>
      <div className="min-h-0 flex-1">
        {entries === 'loading' && (
          <div className="flex items-center gap-2 px-4 py-3 text-[12px] text-muted">
            <Loader2 size={13} className="animate-spin" /> reading table…
          </div>
        )}
        {typeof entries === 'object' && 'error' in entries && <div className="px-4 py-3 text-[12px] text-red-300">{entries.error}</div>}
        {Array.isArray(entries) && (
          <VirtualList
            items={list}
            rowHeight={22}
            render={(e) => (
              <div className="flex h-full items-center gap-2 border-b border-line/40 px-3 text-[11.5px] hover:bg-white/[0.03]">
                <input
                  type="checkbox"
                  className="accent-accent"
                  checked={checked.has(e.path)}
                  onChange={() =>
                    setChecked((c) => {
                      const n = new Set(c)
                      n.has(e.path) ? n.delete(e.path) : n.add(e.path)
                      return n
                    })
                  }
                />
                <span className="min-w-0 flex-1 truncate font-mono text-zinc-300">{e.path}</span>
                <span className={clsx('w-16', e.kind === 'rpf' ? 'text-accent' : e.kind === 'resource' ? 'text-emerald-300/80' : 'text-muted')}>
                  {e.kind}
                  {e.encrypted && ' 🔒'}
                </span>
                <span className="w-20 text-right tabular-nums text-zinc-500">{formatKiB(e.sizeBytes)}</span>
              </div>
            )}
          />
        )}
      </div>
    </div>
  )
}
