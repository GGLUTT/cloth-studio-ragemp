import type { ReactNode } from 'react'

export function PageHeader({
  icon, title, subtitle, right
}: { icon: ReactNode; title: string; subtitle: string; right?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-6 border-b border-line pb-5">
      <div>
        <h1 className="flex items-center gap-2.5 text-[16px] font-semibold text-white">
          <span className="text-accent">{icon}</span>
          {title}
        </h1>
        <p className="mt-1.5 text-[12.5px] text-muted">{subtitle}</p>
      </div>
      {right && <div className="pt-6 text-[11.5px] text-muted">{right}</div>}
    </div>
  )
}
