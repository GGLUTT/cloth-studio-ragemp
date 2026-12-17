import { useEffect, useRef } from 'react'
import clsx from 'clsx'
import { Eraser, FileText, Filter } from 'lucide-react'
import type { LogEntry, LogLevel } from '@shared/types'
import { useArchives } from '../../store/useArchives'

const LEVEL_CLS: Record<LogLevel, string> = {
  debug: 'text-dim',
  info: 'text-zinc-300',
  warn: 'text-amber-300',
  error: 'text-red-300'
}

function fmtTime(ts: number): string {
  const d = new Date(ts)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** Консоль журнала операций: записи приходят из main по IPC в реальном времени, автопрокрутка вниз.
 *  sourcePrefix — показывать только источники с этим префиксом (например «ragemp»), match — подстрока в тексте. */
export function LogConsole({ jobId, sourcePrefix, match }: { jobId?: string | null; sourcePrefix?: string; match?: string }) {
  const log = useArchives((s) => s.log)
  const level = useArchives((s) => s.logLevel)
  const { setLogLevel, clearLog, openLogFile } = useArchives.getState()
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  const rows = log.filter(
    (e) =>
      (level === 'all' || e.level === 'warn' || e.level === 'error') &&
      (!jobId || !e.jobId || e.jobId === jobId) &&
      (!sourcePrefix || e.source.startsWith(sourcePrefix)) &&
      (!match || e.text.includes(match))
  )

  useEffect(() => {
    const el = ref.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [rows.length])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3 text-[11px] text-muted">
        <span className="font-semibold uppercase tracking-wider">Журнал</span>
        <span className="tabular-nums">{rows.length}</span>
        <button
          className={clsx('link-btn ml-2 flex items-center gap-1', level === 'warn' && 'text-amber-300')}
          onClick={() => setLogLevel(level === 'all' ? 'warn' : 'all')}
          title="Только предупреждения и ошибки"
        >
          <Filter size={12} /> {level === 'all' ? 'все' : 'проблемы'}
        </button>
        <span className="flex-1" />
        <button className="link-btn flex items-center gap-1" onClick={openLogFile} title="Открыть файл журнала">
          <FileText size={12} /> файл
        </button>
        <button className="link-btn flex items-center gap-1" onClick={clearLog} title="Очистить">
          <Eraser size={12} /> очистить
        </button>
      </div>
      <div
        ref={ref}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
        }}
        className="min-h-0 flex-1 select-text overflow-auto bg-[#0b0b0d] px-3 py-2 font-mono text-[11.5px] leading-[1.55]"
      >
        {rows.length === 0 && <div className="text-dim">Пока пусто — записи появятся при сканировании и выгрузке.</div>}
        {rows.map((e) => (
          <Row key={e.seq} e={e} />
        ))}
      </div>
    </div>
  )
}

function Row({ e }: { e: LogEntry }) {
  return (
    <div className={clsx('whitespace-pre-wrap break-all', LEVEL_CLS[e.level])}>
      <span className="text-dim">{fmtTime(e.ts)}</span> <span className="text-accent/80">{e.source}</span> {e.text}
    </div>
  )
}
