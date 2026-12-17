import { useMemo } from 'react'
import type { RmCategory, RmFormatId, RmStatus } from '@shared/ragemp'
import { filteredFiles, STATUS_LABEL, useRageMp } from '../../../store/useRageMp'
import { FileDetails } from '../FileDetails'
import { FileTable } from '../FileTable'
import { SplitPane } from '../SplitPane'

const sel = 'h-8 rounded-lg border border-line bg-elevated px-2 text-[11.5px] text-zinc-100 outline-none focus:border-accent'

/** Cache Scanner: фильтры + таблица файлов + детали выбранного */
export function ScannerTab() {
  const files = useRageMp((s) => s.files)
  const order = useRageMp((s) => s.order)
  const filter = useRageMp((s) => s.filter)
  const selectedId = useRageMp((s) => s.selectedId)
  const checked = useRageMp((s) => s.checked)
  const scanPhase = useRageMp((s) => s.scanPhase)
  const { setFilter, clearChecked } = useRageMp.getState()

  const list = useMemo(() => filteredFiles({ files, order, filter }), [files, order, filter])
  const formats = useMemo(() => [...new Set([...files.values()].map((f) => f.detection.format))].sort(), [files])
  const selected = selectedId ? files.get(selectedId) ?? null : null

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-2 flex shrink-0 flex-wrap items-center gap-2 text-[11.5px]">
        <input
          value={filter.search}
          onChange={(e) => setFilter({ search: e.target.value })}
          placeholder="search name, type, path or sha256 prefix…"
          className="h-8 w-72 rounded-lg border border-line bg-elevated px-3 text-[11.5px] text-zinc-100 outline-none focus:border-accent"
        />
        <select className={sel} value={filter.status} onChange={(e) => setFilter({ status: e.target.value as RmStatus | 'all' })}>
          <option value="all">all statuses</option>
          {(Object.keys(STATUS_LABEL) as RmStatus[]).map((k) => (
            <option key={k} value={k}>
              {STATUS_LABEL[k]}
            </option>
          ))}
        </select>
        <select className={sel} value={filter.format} onChange={(e) => setFilter({ format: e.target.value as RmFormatId | 'all' })}>
          <option value="all">all formats</option>
          {formats.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
        <select className={sel} value={filter.category} onChange={(e) => setFilter({ category: e.target.value as RmCategory | 'all' })}>
          <option value="all">all categories</option>
          {(['client', 'cef', 'dlc', 'textures', 'models', 'images', 'fonts', 'binary', 'unknown'] as RmCategory[]).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <span className="text-muted">
          {list.length} of {files.size}
          {checked.size > 0 && (
            <>
              {' '}
              · checked {checked.size}{' '}
              <button className="link-btn" onClick={clearChecked}>
                clear
              </button>
            </>
          )}
          {scanPhase && scanPhase !== 'done' && <span className="ml-2 text-amber-300">scanning: {scanPhase}…</span>}
        </span>
      </div>
      <SplitPane
        id="scanner"
        defaultSize={760}
        min={420}
        first={
          <div className="card-surface flex h-full min-h-0 flex-col overflow-hidden">
            <FileTable files={list} emptyHint={files.size === 0 ? 'Select the RAGE MP cache folder and press "Scan Cache".' : 'No files match the current filter.'} />
          </div>
        }
        second={
          <div className="card-surface h-full min-h-0 overflow-hidden">
            <FileDetails file={selected} />
          </div>
        }
      />
    </div>
  )
}
