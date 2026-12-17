import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import clsx from 'clsx'
import { Popover } from './Popover'

export interface Option<T> {
  value: T
  label: ReactNode
  hint?: ReactNode
}

interface Props<T> {
  value: T
  options: Option<T>[]
  onChange(v: T): void
  className?: string
  /** Что показать в кнопке (по умолчанию — label выбранной опции) */
  display?: ReactNode
  size?: 'lg' | 'md' | 'sm'
  maxHeight?: number
}

export function Select<T extends string | number>({
  value, options, onChange, className, display, size = 'md', maxHeight
}: Props<T>) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const close = useCallback(() => setOpen(false), [])
  const current = options.find((o) => o.value === value)

  return (
    <>
      <button
        ref={anchor}
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setOpen((v) => !v)
        }}
        className={clsx(
          'flex w-full items-center justify-between gap-2 rounded-lg border text-left transition-colors',
          open ? 'border-zinc-600 bg-[#1d1d22]' : 'border-line bg-elevated hover:border-zinc-600',
          size === 'lg' ? 'h-12 px-4 text-[13px]' : size === 'md' ? 'h-10 px-4 text-[13px]' : 'h-8 px-3 text-[11.5px]',
          className
        )}
      >
        <span className="min-w-0 flex-1 truncate">{display ?? current?.label}</span>
        <ChevronDown size={size === 'sm' ? 14 : 16} className={clsx('shrink-0 text-muted transition-transform', open && 'rotate-180')} />
      </button>
      <Popover anchor={anchor} open={open} onClose={close} maxHeight={maxHeight}>
        {options.map((o) => {
          const active = o.value === value
          return (
            <button
              key={String(o.value)}
              type="button"
              onClick={() => {
                onChange(o.value)
                setOpen(false)
              }}
              className={clsx(
                'flex w-full items-center gap-2 px-3 py-1.5 text-left',
                size === 'sm' ? 'text-[11.5px]' : 'text-[13px]',
                active ? 'bg-accent text-white' : 'text-zinc-200 hover:bg-white/5'
              )}
            >
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {o.hint && <span className={clsx('shrink-0 text-[11px]', active ? 'text-white/80' : 'text-dim')}>{o.hint}</span>}
              {active && <Check size={13} className="shrink-0" />}
            </button>
          )
        })}
      </Popover>
    </>
  )
}
