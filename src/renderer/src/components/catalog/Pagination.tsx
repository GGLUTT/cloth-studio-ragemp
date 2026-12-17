import { ChevronLeft, ChevronRight } from 'lucide-react'

export function Pagination({ page, pages, onChange }: { page: number; pages: number; onChange(p: number): void }) {
  const total = Math.max(1, pages)
  return (
    <div className="flex items-center justify-center gap-3 py-6 text-[12px] text-muted">
      <Arrow disabled={page === 0} onClick={() => onChange(page - 1)} dir="left" />
      <span className="min-w-[56px] text-center font-medium text-zinc-300">
        {page + 1} / {total}
      </span>
      <Arrow disabled={page >= total - 1} onClick={() => onChange(page + 1)} dir="right" />
    </div>
  )
}

function Arrow({ disabled, onClick, dir }: { disabled: boolean; onClick(): void; dir: 'left' | 'right' }) {
  const Icon = dir === 'left' ? ChevronLeft : ChevronRight
  return (
    <button
      disabled={disabled}
      onClick={onClick}
      className="grid h-8 w-8 place-items-center rounded-full border border-line text-muted hover:border-zinc-600 hover:text-white disabled:opacity-30"
      title={dir === 'left' ? 'Назад' : 'Вперёд'}
    >
      <Icon size={15} />
    </button>
  )
}
