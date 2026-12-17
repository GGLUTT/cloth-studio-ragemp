import { useEffect, useState } from 'react'
import { Loader2, Save, X } from 'lucide-react'
import type { RmDisableListPreview } from '@shared/ragemp'
import { useApp } from '../../store/useApp'
import { cleanError } from '../../hooks/useBuildDlc'

/**
 * Помощник DISABLE_ENCRYPTION_LIST: показывает существующий файл и предлагаемый,
 * пишет только по кнопке, с резервной копией существующего файла.
 */
export function DisableListDialog({ serverDir, paths, onClose }: { serverDir: string; paths: string[]; onClose(): void }) {
  const [preview, setPreview] = useState<RmDisableListPreview | null>(null)
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)
  const toast = useApp((s) => s.toast)

  useEffect(() => {
    window.clothStudio.ragemp
      .disableListPreview(serverDir, paths)
      .then((p) => {
        setPreview(p)
        setContent(p.proposed)
      })
      .catch((e) => toast(cleanError(e), 'error'))
  }, [serverDir, paths, toast])

  const write = async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.clothStudio.ragemp.disableListWrite(serverDir, content)
      toast(`Written ${r.path}${r.backupPath ? ` · backup: ${r.backupPath}` : ''}`, 'success')
      onClose()
    } catch (e) {
      toast(cleanError(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/60" onClick={onClose}>
      <div className="card-surface flex h-[70vh] w-[860px] flex-col overflow-hidden shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex h-11 shrink-0 items-center gap-3 border-b border-line px-4">
          <span className="text-[13px] font-semibold text-white">DISABLE_ENCRYPTION_LIST</span>
          <span className="truncate font-mono text-[11px] text-muted">{preview?.path}</span>
          <span className="flex-1" />
          <button className="text-muted hover:text-white" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="shrink-0 border-b border-line px-4 py-2 text-[11.5px] text-muted">
          One path per line, relative to <span className="font-mono">client_packages</span>, backslashes (community-documented format; official use is for <span className="font-mono">dlc.rpf</span>). Listed files are sent to clients
          <span className="text-amber-300"> unencrypted</span>. Pair with <span className="font-mono">&quot;disable-client-packages-ram-cache&quot;: true</span> in conf.json if you want them streamed from disk. Nothing is written until you press Save; an existing file is backed up first.
        </div>
        {!preview ? (
          <div className="grid flex-1 place-items-center text-muted">
            <Loader2 size={16} className="animate-spin" />
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-2 gap-px bg-line">
            <div className="flex min-h-0 flex-col bg-card">
              <div className="h-7 shrink-0 border-b border-line px-3 text-[10.5px] uppercase leading-7 tracking-wider text-dim">Existing {preview.existing == null && '(none)'}</div>
              <pre className="min-h-0 flex-1 select-text overflow-auto p-3 font-mono text-[11px] text-zinc-400">{preview.existing ?? ''}</pre>
            </div>
            <div className="flex min-h-0 flex-col bg-card">
              <div className="h-7 shrink-0 border-b border-line px-3 text-[10.5px] uppercase leading-7 tracking-wider text-dim">Proposed (editable)</div>
              <textarea value={content} onChange={(e) => setContent(e.target.value)} spellCheck={false} className="min-h-0 flex-1 resize-none bg-[#0b0b0d] p-3 font-mono text-[11px] text-zinc-200 outline-none" />
            </div>
          </div>
        )}
        <div className="flex h-12 shrink-0 items-center gap-2 border-t border-line px-4">
          {preview?.existing != null && <span className="text-[11px] text-muted">Backup will be written to {preview.backupPath}</span>}
          <span className="flex-1" />
          <button className="btn-ghost h-8 text-[12px]" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary h-8 text-[12px]" disabled={!preview || busy} onClick={write}>
            <Save size={13} /> Save to server
          </button>
        </div>
      </div>
    </div>
  )
}
