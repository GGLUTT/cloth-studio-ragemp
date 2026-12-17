import { useCallback, useEffect, useMemo, useState } from 'react'
import clsx from 'clsx'
import { ChevronLeft, ChevronRight, Loader2, Search } from 'lucide-react'
import type { RmHexWindow, RmSearchHit, RmStringHit } from '@shared/ragemp'
import { cleanError } from '../../hooks/useBuildDlc'
import { useApp } from '../../store/useApp'

const PAGE = 4096
const WIDTH = 16

/**
 * Hex-просмотр большого файла окнами по 4 КиБ (main читает только нужный диапазон),
 * поиск байтов/текста и извлечение строк — всё только чтение.
 */
export function HexViewer({ path, total }: { path: string; total: number }) {
  const [offset, setOffset] = useState(0)
  const [win, setWin] = useState<RmHexWindow | null>(null)
  const [loading, setLoading] = useState(false)
  const [mode, setMode] = useState<'hex' | 'strings'>('hex')
  const [q, setQ] = useState('')
  const [qMode, setQMode] = useState<'hex' | 'text'>('text')
  const [hits, setHits] = useState<RmSearchHit[] | null>(null)
  const [strings, setStrings] = useState<RmStringHit[] | null>(null)
  const [minLen, setMinLen] = useState(6)
  const [highlight, setHighlight] = useState<number | null>(null)
  const toast = useApp((s) => s.toast)

  const load = useCallback(
    async (off: number) => {
      setLoading(true)
      try {
        const w = await window.clothStudio.ragemp.hex(path, off, PAGE)
        setWin(w)
        setOffset(w.offset)
      } catch (e) {
        toast(cleanError(e), 'error')
      } finally {
        setLoading(false)
      }
    },
    [path, toast]
  )

  useEffect(() => {
    setHits(null)
    setStrings(null)
    setHighlight(null)
    void load(0)
  }, [path, load])

  const rows = useMemo(() => {
    if (!win) return []
    const bytes: number[] = []
    for (let i = 0; i < win.hex.length; i += 2) bytes.push(parseInt(win.hex.slice(i, i + 2), 16))
    const out: { off: number; hex: string[]; asc: string }[] = []
    for (let i = 0; i < bytes.length; i += WIDTH) {
      const row = bytes.slice(i, i + WIDTH)
      out.push({
        off: win.offset + i,
        hex: row.map((b) => b.toString(16).padStart(2, '0')),
        asc: row.map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '·')).join('')
      })
    }
    return out
  }, [win])

  const search = async (): Promise<void> => {
    if (!q.trim()) return
    setLoading(true)
    try {
      const r = await window.clothStudio.ragemp.search(path, q, qMode, 500)
      setHits(r)
      if (r.length === 0) toast('No matches in the first 256 MiB', 'info')
      else goTo(r[0].offset)
    } catch (e) {
      toast(cleanError(e), 'error')
    } finally {
      setLoading(false)
    }
  }

  const goTo = (off: number): void => {
    setHighlight(off)
    void load(Math.max(0, Math.floor(off / WIDTH) * WIDTH - PAGE / 2))
  }

  const loadStrings = async (): Promise<void> => {
    setLoading(true)
    try {
      setStrings(await window.clothStudio.ragemp.strings(path, minLen, 2000))
    } catch (e) {
      toast(cleanError(e), 'error')
    } finally {
      setLoading(false)
    }
  }

  const pages = Math.max(1, Math.ceil(total / PAGE))
  const page = Math.floor(offset / PAGE)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 text-[11px] text-muted">
        <button className={clsx('link-btn', mode === 'hex' && 'text-white')} onClick={() => setMode('hex')}>
          hex
        </button>
        <button
          className={clsx('link-btn', mode === 'strings' && 'text-white')}
          onClick={() => {
            setMode('strings')
            if (!strings) void loadStrings()
          }}
        >
          strings
        </button>
        <span className="mx-1 h-4 w-px bg-line" />
        <button className="link-btn" disabled={page === 0 || loading} onClick={() => load(Math.max(0, offset - PAGE))}>
          <ChevronLeft size={13} />
        </button>
        <span className="tabular-nums">
          page {page + 1} / {pages}
        </span>
        <button className="link-btn" disabled={page >= pages - 1 || loading} onClick={() => load(offset + PAGE)}>
          <ChevronRight size={13} />
        </button>
        <input
          className="h-6 w-28 rounded border border-line bg-elevated px-2 font-mono text-[11px] text-zinc-100 outline-none focus:border-accent"
          placeholder="offset (hex)"
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const v = parseInt((e.target as HTMLInputElement).value.replace(/^0x/i, ''), 16)
              if (!Number.isNaN(v)) goTo(Math.min(v, Math.max(0, total - 1)))
            }
          }}
        />
        <span className="flex-1" />
        <select value={qMode} onChange={(e) => setQMode(e.target.value as 'hex' | 'text')} className="h-6 rounded border border-line bg-elevated px-1 text-[11px] text-zinc-100 outline-none">
          <option value="text">text</option>
          <option value="hex">hex</option>
        </select>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && search()}
          placeholder={qMode === 'hex' ? 'e.g. 52 50 46 37' : 'search bytes…'}
          className="h-6 w-44 rounded border border-line bg-elevated px-2 font-mono text-[11px] text-zinc-100 outline-none focus:border-accent"
        />
        <button className="link-btn flex items-center gap-1" onClick={search} disabled={loading}>
          {loading ? <Loader2 size={12} className="animate-spin" /> : <Search size={12} />} find
        </button>
        {hits && (
          <span className="tabular-nums">
            {hits.length} hit{hits.length === 1 ? '' : 's'}
            {hits.length > 0 && (
              <>
                {' '}
                <button className="link-btn" onClick={() => goTo(hits[(hits.findIndex((h) => h.offset === highlight) + 1) % hits.length].offset)}>
                  next
                </button>
              </>
            )}
          </span>
        )}
      </div>
      {mode === 'hex' ? (
        <div className="min-h-0 flex-1 select-text overflow-auto bg-[#0b0b0d] px-3 py-2 font-mono text-[11.5px] leading-[1.5]">
          {rows.map((r) => (
            <div key={r.off} className="flex gap-3 whitespace-pre">
              <span className="text-dim">{r.off.toString(16).padStart(8, '0')}</span>
              <span>
                {r.hex.map((h, i) => {
                  const abs = r.off + i
                  const hl = highlight != null && abs >= highlight && abs < highlight + Math.max(1, qMode === 'hex' ? q.replace(/[^0-9a-f]/gi, '').length / 2 : q.length)
                  return (
                    <span key={i} className={clsx(hl ? 'bg-accent text-white' : h === '00' ? 'text-dim' : 'text-zinc-200', i === 8 && 'ml-2')}>
                      {h}{' '}
                    </span>
                  )
                })}
              </span>
              <span className="text-emerald-200/80">{r.asc}</span>
            </div>
          ))}
          {rows.length === 0 && !loading && <div className="text-dim">empty</div>}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3 text-[11px] text-muted">
            min length
            <input type="number" min={3} max={64} value={minLen} onChange={(e) => setMinLen(Number(e.target.value) || 4)} className="h-6 w-14 rounded border border-line bg-elevated px-1 text-[11px] text-zinc-100 outline-none" />
            <button className="link-btn" onClick={loadStrings}>
              refresh
            </button>
            {strings && <span className="tabular-nums">{strings.length} strings (first 256 MiB)</span>}
          </div>
          <div className="min-h-0 flex-1 select-text overflow-auto bg-[#0b0b0d] px-3 py-2 font-mono text-[11.5px] leading-[1.5]">
            {strings?.map((s, i) => (
              <div key={i} className="flex gap-3 whitespace-pre">
                <button className="text-dim hover:text-accent" onClick={() => { setMode('hex'); goTo(s.offset) }}>
                  {s.offset.toString(16).padStart(8, '0')}
                </button>
                <span className="w-10 text-dim">{s.encoding === 'utf16le' ? 'u16' : 'asc'}</span>
                <span className="text-zinc-200">{s.text}</span>
              </div>
            ))}
            {strings && strings.length === 0 && <div className="text-dim">No readable strings of that length.</div>}
          </div>
        </div>
      )}
    </div>
  )
}
