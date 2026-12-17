import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Loader2, RotateCw } from 'lucide-react'
import clsx from 'clsx'
import { cleanError } from '../../hooks/useBuildDlc'

/** Кэш URL превью в рамках сессии: id#tex → url */
const cache = new Map<string, string>()

/**
 * Превью карточки: если PNG ещё нет — как только карточка видна на экране,
 * просим main отрендерить настоящую модель. Никаких заглушек: либо картинка,
 * либо «рендер…», либо понятная ошибка с кнопкой «Повторить».
 */
export function PreviewImage({
  itemId, textureIndex, url, alt, className, onReady
}: {
  itemId: string
  textureIndex: number
  url?: string
  alt: string
  className?: string
  onReady?(url: string): void
}) {
  const key = `${itemId}#${textureIndex}`
  const known = url ?? cache.get(key)
  const [src, setSrc] = useState<string | undefined>(known)
  const [error, setError] = useState<string | null>(null)
  const [visible, setVisible] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setSrc(url ?? cache.get(key))
    setError(null)
  }, [key, url])

  useEffect(() => {
    const el = box.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: '200px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    if (src || !visible || error) return
    let alive = true
    window.clothStudio.engine
      .ensurePreview(itemId, textureIndex)
      .then((u) => {
        if (!alive) return
        if (!u) throw new Error('пустой рендер')
        cache.set(key, u)
        setSrc(u)
        onReady?.(u)
      })
      .catch((e) => alive && setError(cleanError(e)))
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, visible, error, itemId, textureIndex, attempt])

  return (
    <div ref={box} className={clsx('relative flex h-full w-full items-center justify-center', className)}>
      {src ? (
        <img src={src} alt={alt} className="h-full w-full object-contain" draggable={false} />
      ) : error ? (
        <div className="flex max-w-[90%] flex-col items-center gap-1.5 text-center" title={error}>
          <AlertTriangle size={18} className="text-amber-400" />
          <span className="line-clamp-2 text-[10.5px] text-amber-200/90">Ошибка превью: {error}</span>
          <button
            onClick={(e) => {
              e.stopPropagation()
              setError(null)
              setAttempt((a) => a + 1)
            }}
            className="flex items-center gap-1 rounded bg-white/5 px-2 py-0.5 text-[10.5px] text-zinc-300 hover:bg-white/10"
          >
            <RotateCw size={11} /> Повторить
          </button>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-2 text-dim">
          <Loader2 size={20} className="animate-spin" />
          <span className="text-[10.5px]">Рендер превью…</span>
        </div>
      )}
    </div>
  )
}
