import type { ReactNode } from 'react'
import clsx from 'clsx'
import {
  Archive, Car, Check, ChevronRight, Clapperboard, Download, HardDriveDownload, Wand2, LayoutGrid, Map as MapIcon, Package, Settings, Shirt, UserRound, Users
} from 'lucide-react'
import type { GenderFilter } from '@shared/types'
import { useApp, type View } from '../../store/useApp'
import { Logo } from './Logo'

function NavItem({
  icon, label, active, badge, onClick
}: { icon: ReactNode; label: string; active?: boolean; badge?: number; onClick(): void }) {
  return (
    <button
      onClick={onClick}
      className={clsx(
        'group relative flex h-9 w-full items-center gap-3 rounded-lg px-3 text-[13.5px] transition-colors',
        active ? 'font-semibold text-white' : 'text-zinc-400 hover:bg-white/[0.03] hover:text-zinc-100'
      )}
    >
      {active && <span className="absolute -left-4 top-1.5 h-6 w-1.5 rounded-r-full bg-accent" />}
      <span className={clsx('shrink-0', active ? 'text-accent' : 'text-zinc-500 group-hover:text-zinc-300')}>{icon}</span>
      <span className="flex-1 truncate text-left">{label}</span>
      {badge != null && (
        <span className="min-w-[22px] rounded-md bg-accent px-1.5 py-px text-center text-[10.5px] font-semibold text-white">
          {badge}
        </span>
      )}
    </button>
  )
}

const Divider = () => <div className="mx-3 my-3 h-px bg-line" />

const GENDERS: { id: GenderFilter; label: string; icon: ReactNode }[] = [
  { id: 'male', label: 'Мужское', icon: <MarsIcon /> },
  { id: 'female', label: 'Женское', icon: <VenusIcon /> },
  { id: 'all', label: 'Всё', icon: <Users size={16} /> }
]

export function Sidebar() {
  const { view, setView, gender, setGender, selected, catalog, jobs } = useApp()
  const activeJobs = jobs.length
  const go = (v: View) => () => setView(v)
  const clothingView = view === 'catalog' || view === 'pack'

  return (
    <aside className="flex w-[216px] shrink-0 flex-col border-r border-line bg-panel">
      <div className="drag flex h-[112px] items-center justify-center pt-3">
        <Logo />
      </div>

      <nav className="flex-1 overflow-y-auto px-4 pt-4">
        {GENDERS.map((g) => (
          <NavItem
            key={g.id}
            icon={g.icon}
            label={g.label}
            active={clothingView && gender === g.id}
            onClick={() => {
              setGender(g.id)
              if (!clothingView) setView('catalog')
            }}
          />
        ))}

        <Divider />
        <NavItem icon={<LayoutGrid size={16} />} label="Каталог одежды" active={view === 'catalog'} onClick={go('catalog')} />
        <NavItem icon={<Check size={16} />} label="В паке" active={view === 'pack'} badge={selected.length} onClick={go('pack')} />
        <NavItem
          icon={<Car size={16} />}
          label="Машины"
          active={view === 'vehicles'}
          badge={catalog?.vehicles.length}
          onClick={go('vehicles')}
        />
        <NavItem
          icon={<MapIcon size={16} />}
          label="Карты и интерьеры"
          active={view === 'world'}
          badge={catalog ? (catalog.maps.length + catalog.interiors.length) || undefined : undefined}
          onClick={go('world')}
        />
        <NavItem
          icon={<Clapperboard size={16} />}
          label="Анимации"
          active={view === 'anims'}
          badge={catalog?.anims.length || undefined}
          onClick={go('anims')}
        />
        <NavItem icon={<Wand2 size={16} />} label="Конструктор" active={view === 'editor'} onClick={go('editor')} />
        <NavItem icon={<Shirt size={16} />} label="Образы" active={view === 'outfits'} onClick={go('outfits')} />

        <Divider />
        <NavItem icon={<Package size={16} />} label="Мой пак" active={view === 'mypack'} onClick={go('mypack')} />
        <NavItem
          icon={<Download size={16} />}
          label="Выгрузки"
          active={view === 'exports'}
          badge={activeJobs || undefined}
          onClick={go('exports')}
        />
        <NavItem icon={<Archive size={16} />} label="Архивы" active={view === 'archives'} onClick={go('archives')} />
        <NavItem icon={<HardDriveDownload size={16} />} label="RAGE MP Dumper" active={view === 'ragemp'} onClick={go('ragemp')} />

        <Divider />
        <NavItem icon={<Settings size={16} />} label="Настройки" active={view === 'settings'} onClick={go('settings')} />
      </nav>

      <button
        onClick={go('settings')}
        className="flex h-14 items-center gap-3 border-t border-line px-5 text-[13px] font-medium text-zinc-200 hover:bg-white/[0.03]"
      >
        <span className="grid h-7 w-7 place-items-center rounded-full bg-elevated text-muted">
          <UserRound size={15} />
        </span>
        <span className="flex-1 text-left">Рабочее место</span>
        <ChevronRight size={15} className="text-muted" />
      </button>
    </aside>
  )
}

function MarsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="10" cy="14" r="6" />
      <path d="M14.5 9.5 21 3M15 3h6v6" />
    </svg>
  )
}

function VenusIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="9" r="6" />
      <path d="M12 15v7M9 19h6" />
    </svg>
  )
}
