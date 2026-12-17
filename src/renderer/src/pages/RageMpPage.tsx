import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { Download, FolderInput, FolderOutput, HardDriveDownload, Loader2, ScanSearch, Square, Wand2 } from 'lucide-react'
import { PageHeader } from '../components/shell/PageHeader'
import { LogConsole } from '../components/archives/LogConsole'
import { RM_TABS, useRageMp } from '../store/useRageMp'
import { useApp } from '../store/useApp'
import { OverviewTab } from '../components/ragemp/tabs/OverviewTab'
import { ScannerTab } from '../components/ragemp/tabs/ScannerTab'
import { ClientDecoderTab } from '../components/ragemp/tabs/ClientDecoderTab'
import { DlcRecoveryTab } from '../components/ragemp/tabs/DlcRecoveryTab'
import { CefRecoveryTab } from '../components/ragemp/tabs/CefRecoveryTab'
import { InspectorTab } from '../components/ragemp/tabs/InspectorTab'
import { RecoveredTab } from '../components/ragemp/tabs/RecoveredTab'
import { useArchives } from '../store/useArchives'

/** Строка пути: показ + редактирование вручную (вставить путь, Enter — сохранить, Esc — отмена) */
function PathLine({ label, value, placeholder, disabled, onChange }: { label: string; value: string; placeholder: string; disabled: boolean; onChange(v: string): void }) {
  const [edit, setEdit] = useState<string | null>(null)
  return (
    <div className="flex items-center gap-2">
      <span className="w-28 shrink-0">{label}:</span>
      {edit == null ? (
        <>
          <span className={clsx('truncate', value ? 'text-zinc-300' : 'text-dim')} title={value}>
            {value || placeholder}
          </span>
          <button className="link-btn shrink-0" disabled={disabled} onClick={() => setEdit(value)}>
            edit
          </button>
        </>
      ) : (
        <input
          autoFocus
          value={edit}
          onChange={(e) => setEdit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              onChange(edit.trim())
              setEdit(null)
            } else if (e.key === 'Escape') setEdit(null)
          }}
          onBlur={() => setEdit(null)}
          className="h-6 flex-1 rounded border border-accent bg-elevated px-2 font-mono text-[11.5px] text-zinc-100 outline-none"
          placeholder="paste a folder path and press Enter"
        />
      )}
    </div>
  )
}

/**
 * RAGE MP Dumper — анализ кэша client_resources и восстановление поддерживаемых ресурсов.
 * Панель инструментов, вкладки, строка состояния с прогрессом текущей задачи.
 */
export function RageMpPage() {
  const s = useRageMp()
  const jobs = useApp((st) => st.jobs)
  const engine = useApp((st) => st.engine)

  useEffect(() => {
    void useRageMp.getState().init()
    void useArchives.getState().init() // журнал (LogBus) привязан к хранилищу архивов
  }, [])

  const activeId = s.decodeJobId ?? s.scanJobId
  const active = activeId ? jobs.find((j) => j.id === activeId) : jobs.find((j) => j.kind === 'ragemp' && (j.status === 'running' || j.status === 'queued'))
  const running = !!active && (active.status === 'running' || active.status === 'queued')
  const hasScan = s.files.size > 0

  return (
    <div className="flex h-full min-h-0 flex-col px-8 pb-4">
      <PageHeader
        icon={<HardDriveDownload size={18} />}
        title="RAGE MP Dumper"
        subtitle="Analyze RAGE MP cache files and recover supported resources."
        right={<span>Engine: {engine?.mode === 'native' ? 'ClothStudio.Engine (RPF contents available)' : 'demo (RPF headers only)'}</span>}
      />

      <div className="card-surface mt-4 shrink-0 px-4 py-2.5 font-mono text-[11.5px] leading-[1.6] text-muted">
        <PathLine label="Input" value={s.settings.cacheDir} placeholder="not selected (e.g. G:/RAGEMP/client_resources or one server folder)" disabled={running} onChange={(v) => s.setPaths({ cacheDir: v })} />
        <PathLine label="Output" value={s.settings.outDir} placeholder="<workspace>/ClothStudio_Recovery" disabled={running} onChange={(v) => s.setPaths({ outDir: v })} />
        <PathLine label="Server source" value={s.settings.serverDir} placeholder="none (optional: your server-files folder)" disabled={running} onChange={(v) => s.setPaths({ serverDir: v })} />
        {s.settings.mappingFiles.length > 0 && <div>Mappings: {s.settings.mappingFiles.length} file(s) — see Overview</div>}
      </div>

      <div className="mt-3 flex shrink-0 flex-wrap items-center gap-2">
        <button className="btn-ghost h-9 text-[12px]" onClick={s.pickCacheDir} disabled={running}>
          <FolderInput size={14} /> Select RAGE MP Folder
        </button>
        <button className="btn-primary h-9 text-[12px]" onClick={() => s.scan(false)} disabled={running || !s.settings.cacheDir} title="Shift+click: rehash everything (ignore the index)">
          {s.scanJobId ? <Loader2 size={14} className="animate-spin" /> : <ScanSearch size={14} />} Scan Cache
        </button>
        <button className="btn-ghost h-9 text-[12px]" onClick={s.pickOutDir} disabled={running}>
          <FolderOutput size={14} /> Select Output
        </button>
        <button className="btn-ghost h-9 text-[12px]" onClick={() => s.decode(s.checked.size ? 'checked' : 'all')} disabled={running || !hasScan} title={s.checked.size ? `Decode ${s.checked.size} checked files` : 'Run the recovery pipeline on every scanned file'}>
          <Wand2 size={14} /> Decode Supported{s.checked.size ? ` (${s.checked.size})` : ''}
        </button>
        <button className="btn-ghost h-9 text-[12px]" onClick={() => s.decode('all')} disabled={running || !hasScan} title="Decode everything and write the recovery manifest">
          <Download size={14} /> Export All
        </button>
        <button className="btn-ghost h-9 text-[12px] hover:border-red-500/60 hover:text-red-300" onClick={s.cancel} disabled={!running}>
          <Square size={12} fill="currentColor" /> Cancel
        </button>
      </div>

      <div className="mt-3 flex shrink-0 items-center gap-1 border-b border-line text-[12px]">
        {RM_TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => s.setTab(t.id)}
            className={clsx('relative -mb-px h-9 px-3', s.tab === t.id ? 'border-b-2 border-accent font-semibold text-white' : 'text-zinc-400 hover:text-zinc-100')}
          >
            {t.label}
            {t.id === 'recovered' && s.decodeResult && <span className="ml-1.5 rounded bg-elevated px-1 text-[10px] text-emerald-300">{s.decodeResult.written}</span>}
          </button>
        ))}
      </div>

      <div className="mt-3 flex min-h-0 flex-1 flex-col">
        {s.tab === 'overview' && <OverviewTab />}
        {s.tab === 'scanner' && <ScannerTab />}
        {s.tab === 'client' && <ClientDecoderTab />}
        {s.tab === 'dlc' && <DlcRecoveryTab />}
        {s.tab === 'cef' && <CefRecoveryTab />}
        {s.tab === 'inspector' && <InspectorTab />}
        {s.tab === 'recovered' && <RecoveredTab />}
        {s.tab === 'logs' && (
          <div className="card-surface min-h-0 flex-1 overflow-hidden">
            <LogConsole sourcePrefix="ragemp" />
          </div>
        )}
      </div>

      <div className="mt-3 flex h-9 shrink-0 items-center gap-3 rounded-lg border border-line bg-panel px-3 text-[12px]">
        {active ? (
          <>
            <span className={clsx('shrink-0', active.status === 'error' ? 'text-red-300' : active.status === 'done' ? 'text-emerald-300' : active.status === 'cancelled' ? 'text-zinc-400' : 'text-amber-300')}>{active.title}</span>
            <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-elevated">
              <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${Math.round(active.progress * 100)}%` }} />
            </div>
            <span className="w-10 shrink-0 text-right tabular-nums text-zinc-300">{Math.round(active.progress * 100)}%</span>
            <span className="max-w-[45%] truncate text-muted" title={active.detail}>
              {active.detail}
            </span>
          </>
        ) : (
          <span className="text-muted">{hasScan ? `${s.files.size} files scanned · checked ${s.checked.size}` : 'No active jobs'}</span>
        )}
      </div>
    </div>
  )
}
