import { Check } from 'lucide-react'
import clsx from 'clsx'

export function Checkbox({ checked, onChange, title }: { checked: boolean; onChange(): void; title?: string }) {
  return (
    <button
      type="button"
      title={title}
      aria-pressed={checked}
      onClick={(e) => {
        e.stopPropagation()
        onChange()
      }}
      className={clsx(
        'grid h-6 w-6 place-items-center rounded-md border transition-colors',
        checked ? 'border-accent bg-accent text-white' : 'border-zinc-600/70 bg-black/40 hover:border-zinc-400'
      )}
    >
      {checked && <Check size={14} strokeWidth={3} />}
    </button>
  )
}
