import { useEffect, useRef, useState, type ReactNode } from 'react'

/**
 * Виртуализированный список фиксированной высоты строк: рендерятся только видимые + запас.
 * Для таблиц на 10 000+ строк без зависимостей.
 */
export function VirtualList<T>({
  items, rowHeight, render, header, overscan = 12, className, onKeyNav
}: {
  items: T[]
  rowHeight: number
  render(item: T, index: number): ReactNode
  header?: ReactNode
  overscan?: number
  className?: string
  onKeyNav?(delta: number): void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [height, setHeight] = useState(600)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setHeight(el.clientHeight))
    ro.observe(el)
    setHeight(el.clientHeight)
    return () => ro.disconnect()
  }, [])

  const total = items.length * rowHeight
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
  const end = Math.min(items.length, Math.ceil((scrollTop + height) / rowHeight) + overscan)
  const slice = items.slice(start, end)

  return (
    <div
      ref={ref}
      tabIndex={0}
      onKeyDown={(e) => {
        if (!onKeyNav) return
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          onKeyNav(1)
        } else if (e.key === 'ArrowUp') {
          e.preventDefault()
          onKeyNav(-1)
        }
      }}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      className={className ?? 'min-h-0 flex-1 overflow-auto outline-none'}
    >
      {header && <div className="sticky top-0 z-10">{header}</div>}
      <div style={{ height: total, position: 'relative' }}>
        <div style={{ position: 'absolute', top: start * rowHeight, left: 0, right: 0 }}>
          {slice.map((it, i) => (
            <div key={start + i} style={{ height: rowHeight }}>
              {render(it, start + i)}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
