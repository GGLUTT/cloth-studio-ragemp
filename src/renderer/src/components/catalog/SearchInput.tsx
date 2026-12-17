import { useEffect, useRef } from 'react'
import { Search, X } from 'lucide-react'

export function SearchInput({
  value, onChange, placeholder = 'Название, модель или пак…'
}: { value: string; onChange(v: string): void; placeholder?: string }) {
  const ref = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK') {
        e.preventDefault()
        ref.current?.focus()
        ref.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <label className="flex h-12 min-w-0 flex-1 items-center gap-3 rounded-lg border border-line bg-elevated px-4 focus-within:border-zinc-500">
      <Search size={16} className="shrink-0 text-muted" />
      <input
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && onChange('')}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-white outline-none placeholder:text-dim"
      />
      {value ? (
        <button onClick={() => onChange('')} className="text-muted hover:text-white" title="Очистить">
          <X size={14} />
        </button>
      ) : (
        <kbd className="shrink-0 text-[10.5px] text-dim">Ctrl K</kbd>
      )}
    </label>
  )
}
