import clsx from 'clsx'

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange(v: boolean): void; label: string }) {
  return (
    <button type="button" onClick={() => onChange(!checked)} className="group flex items-center gap-2.5">
      <span
        className={clsx(
          'relative h-[18px] w-8 rounded-full border transition-colors',
          checked ? 'border-accent bg-accent' : 'border-line bg-elevated'
        )}
      >
        <span
          className={clsx(
            'absolute top-[2px] h-3 w-3 rounded-full bg-white transition-all',
            checked ? 'left-[16px]' : 'left-[2px]'
          )}
        />
      </span>
      <span className="text-[12px] text-muted group-hover:text-zinc-200">{label}</span>
    </button>
  )
}
