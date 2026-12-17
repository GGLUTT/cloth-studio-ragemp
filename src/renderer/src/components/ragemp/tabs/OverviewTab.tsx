import { useEffect } from 'react'
import clsx from 'clsx'
import { FileJson, FolderOpen, KeyRound, Server, X } from 'lucide-react'
import { useRageMp } from '../../../store/useRageMp'
import { formatInt, formatKiB } from '../../../lib/format'

function Stat({ label, value, hint, tone }: { label: string; value: string | number; hint?: string; tone?: string }) {
  return (
    <div className="card-surface px-4 py-3">
      <div className="text-[10.5px] uppercase tracking-wider text-dim">{label}</div>
      <div className={clsx('mt-1 text-[20px] font-semibold tabular-nums', tone ?? 'text-white')}>{value}</div>
      {hint && <div className="mt-0.5 truncate text-[11px] text-muted" title={hint}>{hint}</div>}
    </div>
  )
}

/** Обзор: реальная статистика сканирования, источники путей/ключей, провайдеры дешифрования */
export function OverviewTab() {
  const s = useRageMp()
  const stats = s.stats
  useEffect(() => {
    if (!s.providers) void s.loadProviders()
  }, [s.providers, s.loadProviders]) // eslint-disable-line react-hooks/exhaustive-deps

  const fmts = stats ? Object.entries(stats.formats).sort((a, b) => b[1] - a[1]) : []
  const statuses = stats ? Object.entries(stats.statuses).sort((a, b) => b[1] - a[1]) : []

  return (
    <div className="h-full min-h-0 overflow-auto pr-1">
      <div className="grid grid-cols-4 gap-3 xl:grid-cols-8">
        <Stat label="Cached files" value={stats ? formatInt(stats.totalFiles) : '—'} hint={s.scanRoot || 'no scan yet'} />
        <Stat label="Cached size" value={stats ? formatKiB(stats.totalBytes) : '—'} hint={stats ? `${formatInt(stats.hashed)} hashed` : undefined} />
        <Stat label="Recognized formats" value={stats ? formatInt(stats.recognized) : '—'} hint={fmts.filter(([k]) => k !== 'unknown').slice(0, 3).map(([k, v]) => `${k} ${v}`).join(' · ')} tone="text-sky-300" />
        <Stat label="Compressed" value={stats ? formatInt(stats.compressed) : '—'} tone="text-sky-300" />
        <Stat label="Encrypted / suspected" value={stats ? formatInt(stats.encryptedSuspected) : '—'} hint="near-random bytes, no signature" tone="text-amber-300" />
        <Stat label="Decoded" value={stats ? formatInt(stats.decoded) : '—'} hint="decoded · decompressed · from source" tone="text-emerald-300" />
        <Stat label="Unsupported" value={stats ? formatInt(stats.unsupported) : '—'} hint="opaque or unknown format" />
        <Stat label="Exported" value={stats ? formatInt(stats.exported) : '—'} hint={s.decodeResult?.outputDir} tone="text-emerald-200" />
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3">
        <div className="card-surface p-4 text-[12px]">
          <div className="mb-2 text-[13px] font-semibold text-white">Scan result by status</div>
          {statuses.length === 0 && <div className="text-dim">Run a scan to populate statistics.</div>}
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-[11.5px]">
            {statuses.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-2 border-b border-line/40">
                <span className="text-zinc-300">{k}</span>
                <span className="tabular-nums text-zinc-400">{v}</span>
              </div>
            ))}
          </div>
          {s.stats && (
            <div className="mt-3 text-[11.5px] text-muted">
              {s.looksLikeRageCache
                ? 'Layout matches RAGE MP 1.1 client_resources (32-hex file names, .storage). Opaque files are reported as "Encrypted — Key Required": there is no authorized decoder for this cache format.'
                : 'Layout does not look like a RAGE MP 1.1 cache; opaque files are reported as "Unsupported Format".'}
            </div>
          )}
          <div className="mt-3 text-[13px] font-semibold text-white">Formats</div>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {fmts.map(([k, v]) => (
              <span key={k} className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
                {k} <span className="text-dim">{v}</span>
              </span>
            ))}
          </div>
        </div>

        <div className="card-surface p-4 text-[12px]">
          <div className="mb-2 text-[13px] font-semibold text-white">Path &amp; key sources</div>
          <div className="text-muted">
            Original paths are restored only from reliable sources: user mapping files, previous recovery manifests, sha256 matches with your server&apos;s
            client_packages, or a name-derivation probe that actually matches cache names. Everything else goes to <span className="font-mono">unmapped/</span>.
          </div>
          <div className="mt-3 flex items-center gap-2">
            <button className="btn-ghost h-8 text-[11.5px]" onClick={s.pickMappingFiles}>
              <FileJson size={13} /> Add mapping / key manifest
            </button>
            <button className="btn-ghost h-8 text-[11.5px]" onClick={s.pickServerDir}>
              <Server size={13} /> {s.settings.serverDir ? 'Change server folder' : 'Select my server folder'}
            </button>
          </div>
          <div className="mt-2 space-y-1">
            {s.settings.mappingFiles.map((f) => (
              <div key={f} className="flex items-center gap-2 rounded bg-elevated px-2 py-1 font-mono text-[11px] text-zinc-300">
                <span className="flex-1 truncate" title={f}>
                  {f}
                </span>
                <button className="text-muted hover:text-white" onClick={() => s.removeMappingFile(f)} title="Remove">
                  <X size={12} />
                </button>
              </div>
            ))}
            {s.settings.serverDir && (
              <div className="flex items-center gap-2 rounded bg-elevated px-2 py-1 font-mono text-[11px] text-zinc-300">
                <Server size={12} className="text-dim" />
                <span className="flex-1 truncate">{s.settings.serverDir}</span>
                <button className="text-muted hover:text-white" onClick={() => window.clothStudio.files.openPath(s.settings.serverDir)}>
                  <FolderOpen size={12} />
                </button>
              </div>
            )}
          </div>
          <label className="mt-3 flex items-center gap-2 text-[11.5px] text-zinc-300">
            <input type="checkbox" className="accent-accent" checked={s.settings.includeUnknown} onChange={(e) => s.setIncludeUnknown(e.target.checked)} />
            Also copy opaque files to <span className="font-mono">unknown/</span> (raw copies, never counted as decoded)
          </label>
        </div>
      </div>

      <div className="card-surface mt-3 p-4 text-[12px]">
        <div className="mb-2 flex items-center gap-2 text-[13px] font-semibold text-white">
          <KeyRound size={14} className="text-accent" /> Decryption providers
          {s.providers && (
            <span className="ml-auto text-[11px] font-normal text-muted">
              zstd in this runtime: {s.providers.zstdAvailable ? <span className="text-emerald-300">available</span> : <span className="text-amber-300">not available (Electron&apos;s Node is below 22.15)</span>}
            </span>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {s.providers?.providers.map((p) => (
            <div key={p.id} className={clsx('rounded-lg border p-3', p.available ? 'border-line' : 'border-amber-500/30 bg-amber-500/5')}>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[12px] text-white">{p.id}</span>
                <span className={clsx('rounded px-1.5 text-[10.5px]', p.available ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300')}>{p.available ? 'available' : 'unavailable'}</span>
              </div>
              <div className="mt-1 text-[11.5px] text-zinc-300">{p.format}</div>
              <dl className="mt-2 grid grid-cols-[110px_1fr] gap-x-2 gap-y-0.5 text-[11px]">
                <dt className="text-dim">required inputs</dt>
                <dd className="text-zinc-400">{p.requiredInputs.join('; ')}</dd>
                <dt className="text-dim">keys</dt>
                <dd className="text-zinc-400">{p.keyRequirements}</dd>
                <dt className="text-dim">metadata</dt>
                <dd className="text-zinc-400">{p.metadataRequirements}</dd>
                <dt className="text-dim">validation</dt>
                <dd className="text-zinc-400">{p.validation}</dd>
              </dl>
              <div className="mt-2 text-[11px] text-muted">{p.note}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
