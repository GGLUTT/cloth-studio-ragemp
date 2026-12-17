import { useCallback, useEffect, useMemo, useState } from 'react'
import clsx from 'clsx'
import { ChevronLeft, Info as InfoIcon, Loader2, Pause, Play, Repeat, SkipBack, SkipForward } from 'lucide-react'
import { useApp } from '../../store/useApp'
import { cleanError } from '../../hooks/useBuildDlc'
import { SceneViewer, type AnimControl } from './SceneViewer'

const SPEEDS = [0.25, 0.5, 1, 1.5, 2]

/** Проигрыватель анимаций: freemode-пед из игры + анимация из DLC. */
export default function AnimViewer() {
  const { animView, openAnim, catalog } = useApp()
  const dict = catalog?.anims.find((d) => d.id === animView?.dictId)
  const clipIndex = dict?.clips.findIndex((c) => c.name === animView?.clip) ?? -1
  const clip = dict && clipIndex >= 0 ? dict.clips[clipIndex] : undefined

  const [gender, setGender] = useState<'male' | 'female'>('male')
  const [url, setUrl] = useState<string | null>(null)
  const [note, setNote] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [white, setWhite] = useState(false)
  const [ctl, setCtl] = useState<AnimControl>({ playing: true, speed: 1, loop: true, seek: null })
  const [time, setTime] = useState({ t: 0, d: 0 })

  useEffect(() => {
    if (!dict || !clip) return
    let alive = true
    setBusy(true)
    setError(null)
    setUrl(null)
    window.clothStudio.engine
      .getAnimation(dict.id, clip.name, gender)
      .then((r) => {
        if (!alive) return
        setUrl(r.url)
        setNote(r.note || undefined)
        setCtl((c) => ({ ...c, playing: true, seek: 0 }))
      })
      .catch((e) => alive && setError(cleanError(e)))
      .finally(() => alive && setBusy(false))
    return () => {
      alive = false
    }
  }, [dict, clip, gender])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') openAnim(null)
      if (e.key === ' ') {
        e.preventDefault()
        setCtl((c) => ({ ...c, playing: !c.playing }))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openAnim])

  const onTime = useCallback((t: number, d: number) => {
    setTime((p) => (Math.abs(p.t - t) > 0.02 || p.d !== d ? { t, d } : p))
  }, [])
  const onSeeked = useCallback(() => setCtl((c) => ({ ...c, seek: null })), [])
  const go = (delta: number): void => {
    if (!dict) return
    const next = dict.clips[(clipIndex + delta + dict.clips.length) % dict.clips.length]
    openAnim({ dictId: dict.id, clip: next.name })
  }
  const frameKey = useMemo(() => `${dict?.id}#${gender}`, [dict?.id, gender])

  if (!dict || !clip) return null

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/70 backdrop-blur-[2px]" onClick={() => openAnim(null)}>
      <div
        className="flex h-full w-[min(760px,65vw)] flex-col gap-4 overflow-y-auto border-l border-line bg-base p-6 animate-rise"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3">
          <button onClick={() => openAnim(null)} className="btn-ghost h-9 text-[12px]">
            <ChevronLeft size={15} /> Вернуться назад
          </button>
          <div className="ml-auto flex rounded-lg border border-line p-0.5 text-[12px]">
            {(['male', 'female'] as const).map((g) => (
              <button
                key={g}
                onClick={() => setGender(g)}
                className={clsx('rounded-md px-3 py-1', gender === g ? 'bg-accent text-white' : 'text-muted hover:text-white')}
              >
                {g === 'male' ? 'Мужской пед' : 'Женский пед'}
              </button>
            ))}
          </div>
        </div>

        <div className="card-surface relative shrink-0 overflow-hidden">
          <button
            onClick={() => setWhite((v) => !v)}
            className={clsx(
              'absolute right-3 top-3 z-10 rounded-md px-2 py-1 text-[10.5px] font-semibold',
              white ? 'bg-accent text-white' : 'bg-black/50 text-zinc-300 hover:text-white'
            )}
          >
            Белый фон
          </button>
          <div
            className={clsx(
              'relative h-[440px]',
              white ? 'bg-[radial-gradient(circle_at_50%_45%,#ffffff,#d8d8dc_75%)]' : 'bg-[radial-gradient(circle_at_50%_45%,#26262c,#0d0d0f_70%)]'
            )}
          >
            {url && !error && (
              <SceneViewer url={url} kind="ped" frameKey={frameKey} anim={ctl} onTime={onTime} onSeeked={onSeeked} pad={1.25} />
            )}
            {busy && (
              <div className="absolute inset-0 grid place-items-center">
                <div className="flex items-center gap-2 rounded-md bg-black/60 px-3 py-1.5 text-[11.5px] text-zinc-200">
                  <Loader2 size={14} className="animate-spin" /> Готовлю персонажа и анимацию…
                </div>
              </div>
            )}
            {error && <div className="absolute inset-0 grid place-items-center p-8 text-center text-[12px] text-red-300">{error}</div>}
          </div>

          {/* панель управления */}
          <div className="flex items-center gap-3 border-t border-line px-4 py-3">
            <button className="text-muted hover:text-white" onClick={() => go(-1)} title="Предыдущий клип">
              <SkipBack size={16} />
            </button>
            <button
              className="grid h-9 w-9 place-items-center rounded-full bg-accent text-white hover:bg-accent-hover"
              onClick={() => setCtl((c) => ({ ...c, playing: !c.playing }))}
              title="Пробел — пауза"
            >
              {ctl.playing ? <Pause size={16} /> : <Play size={16} className="ml-0.5" />}
            </button>
            <button className="text-muted hover:text-white" onClick={() => go(1)} title="Следующий клип">
              <SkipForward size={16} />
            </button>
            <input
              type="range"
              min={0}
              max={Math.max(0.01, time.d)}
              step={0.01}
              value={time.t}
              onChange={(e) => setCtl((c) => ({ ...c, playing: false, seek: Number(e.target.value) }))}
              className="mx-1 h-1 min-w-0 flex-1 cursor-pointer accent-[#2563eb]"
            />
            <span className="w-[84px] shrink-0 text-right font-mono text-[11px] text-zinc-300">
              {time.t.toFixed(2)} / {time.d.toFixed(2)} с
            </span>
            <select
              value={ctl.speed}
              onChange={(e) => setCtl((c) => ({ ...c, speed: Number(e.target.value) }))}
              className="rounded-md border border-line bg-elevated px-1.5 py-1 text-[11px] text-zinc-200 outline-none"
              title="Скорость"
            >
              {SPEEDS.map((s) => (
                <option key={s} value={s}>
                  ×{s}
                </option>
              ))}
            </select>
            <button
              onClick={() => setCtl((c) => ({ ...c, loop: !c.loop }))}
              className={clsx('rounded-md p-1.5', ctl.loop ? 'bg-accent/20 text-accent' : 'text-muted hover:text-white')}
              title="Повтор"
            >
              <Repeat size={15} />
            </button>
          </div>
        </div>

        {note && (
          <div className="flex items-start gap-2 rounded-lg border border-line bg-elevated px-3 py-2 text-[11.5px] text-zinc-300">
            <InfoIcon size={14} className="mt-0.5 shrink-0 text-accent" /> {note}
          </div>
        )}

        <div>
          <div className="break-all font-mono text-[15px] font-semibold text-white">{clip.name}</div>
          <div className="mt-1 break-all text-[12px] text-muted">
            {dict.name}.ycd · {dict.sourcePack} · клип {clipIndex + 1} из {dict.clips.length}
          </div>
        </div>

        <div className="divide-y divide-line rounded-lg border border-line text-[12px]">
          {dict.clips.map((c) => (
            <button
              key={c.name}
              onClick={() => openAnim({ dictId: dict.id, clip: c.name })}
              className={clsx(
                'flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-white/[0.03]',
                c.name === clip.name && 'bg-accent/10'
              )}
            >
              <Play size={12} className={c.name === clip.name ? 'text-accent' : 'text-dim'} />
              <span className="min-w-0 flex-1 truncate font-mono text-zinc-200">{c.name}</span>
              <span className="text-muted">{c.duration.toFixed(2)} с</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
