import { useCallback, useRef, type ReactNode } from 'react'
import clsx from 'clsx'
import { useRageMp } from '../../store/useRageMp'

/**
 * Две панели с перетаскиваемым разделителем. Размер первой панели (px) сохраняется
 * в localStorage под ключом id (через store.setPane).
 */
export function SplitPane({
  id, direction = 'horizontal', defaultSize = 420, min = 240, max = 1200, first, second, className
}: {
  id: string
  direction?: 'horizontal' | 'vertical'
  defaultSize?: number
  min?: number
  max?: number
  first: ReactNode
  second: ReactNode
  className?: string
}) {
  const size = useRageMp((s) => s.panes[id] ?? defaultSize)
  const setPane = useRageMp((s) => s.setPane)
  const ref = useRef<HTMLDivElement>(null)
  const horizontal = direction === 'horizontal'

  const onDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      const start = horizontal ? e.clientX : e.clientY
      const startSize = size
      const move = (ev: MouseEvent): void => {
        const delta = (horizontal ? ev.clientX : ev.clientY) - start
        const container = ref.current
        const limit = container ? (horizontal ? container.clientWidth : container.clientHeight) - 160 : max
        setPane(id, Math.max(min, Math.min(Math.min(max, limit), startSize + delta)))
      }
      const up = (): void => {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', up)
        document.body.style.cursor = ''
      }
      document.body.style.cursor = horizontal ? 'col-resize' : 'row-resize'
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
    },
    [horizontal, size, id, min, max, setPane]
  )

  return (
    <div ref={ref} className={clsx('flex min-h-0 min-w-0 flex-1', horizontal ? 'flex-row' : 'flex-col', className)}>
      <div className="min-h-0 min-w-0 shrink-0 overflow-hidden" style={horizontal ? { width: size } : { height: size }}>
        {first}
      </div>
      <div
        onMouseDown={onDown}
        className={clsx(
          'group shrink-0 bg-transparent',
          horizontal ? 'w-2 cursor-col-resize' : 'h-2 cursor-row-resize'
        )}
        title="Drag to resize"
      >
        <div className={clsx('rounded-full bg-line transition-colors group-hover:bg-accent', horizontal ? 'mx-auto h-full w-px' : 'my-auto h-px w-full')} />
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">{second}</div>
    </div>
  )
}
