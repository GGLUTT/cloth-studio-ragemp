import { Search } from 'lucide-react'

export function EmptyState({
  hint, onReset, action
}: { hint: string; onReset?(): void; action?: { label: string; onClick(): void } }) {
  return (
    <div className="flex flex-col items-center pt-16">
      <div className="flex h-14 w-[334px] items-center justify-center gap-2.5 rounded-xl border border-accent/30 bg-[linear-gradient(to_bottom,rgba(37,99,235,0.14),rgba(37,99,235,0.03))] text-[12px] font-bold tracking-wider text-white">
        <Search size={14} className="text-muted" />
        ПОКА НИЧЕГО НЕТ
      </div>
      <p className="mt-4 max-w-lg text-center text-[12.5px] text-muted">{hint}</p>
      {action && (
        <button onClick={action.onClick} className="btn-primary mt-4 h-9 text-[12px]">
          {action.label}
        </button>
      )}
      {onReset && (
        <button onClick={onReset} className="btn-ghost mt-4 h-9 text-[12px]">
          Сбросить фильтры
        </button>
      )}
    </div>
  )
}
