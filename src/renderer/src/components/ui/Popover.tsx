import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

interface Props {
  anchor: RefObject<HTMLElement>
  open: boolean
  onClose(): void
  children: ReactNode
  /** Ширина = ширине якоря */
  matchWidth?: boolean
  maxHeight?: number
}

/**
 * Выпадающий слой через портал в body — не обрезается карточками/скроллом.
 * Сам открывается вверх, если внизу не хватает места.
 */
export function Popover({ anchor, open, onClose, children, matchWidth = true, maxHeight = 280 }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null)

  useLayoutEffect(() => {
    if (!open || !anchor.current) return
    const r = anchor.current.getBoundingClientRect()
    const up = window.innerHeight - r.bottom < maxHeight + 12 && r.top > window.innerHeight - r.bottom
    setPos({ left: r.left, top: up ? r.top - 4 : r.bottom + 4, width: r.width, up })
  }, [open, anchor, maxHeight])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node
      if (!ref.current?.contains(t) && !anchor.current?.contains(t)) onClose()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    const onScroll = (e: Event): void => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onClose)
    }
  }, [open, onClose, anchor])

  if (!open || !pos) return null
  return createPortal(
    <div
      ref={ref}
      className="fixed z-50 overflow-y-auto rounded-lg border border-line bg-[#18181c] py-1 shadow-2xl shadow-black/60"
      style={{
        left: pos.left,
        top: pos.up ? undefined : pos.top,
        bottom: pos.up ? window.innerHeight - pos.top : undefined,
        width: matchWidth ? pos.width : undefined,
        minWidth: matchWidth ? undefined : pos.width,
        maxHeight
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body
  )
}
