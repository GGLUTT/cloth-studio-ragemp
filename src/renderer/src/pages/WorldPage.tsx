import { useMemo, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { Box, DoorOpen, FolderOpen, Map as MapIcon, Disc3 } from 'lucide-react'
import { PageHeader } from '../components/shell/PageHeader'
import { SearchInput } from '../components/catalog/SearchInput'
import { EmptyState } from '../components/catalog/EmptyState'
import { Pagination } from '../components/catalog/Pagination'
import { PreviewImage } from '../components/catalog/PreviewImage'
import { Select } from '../components/ui/Select'
import { connectDlc, renderPreviews } from '../hooks/useCatalogActions'
import { formatInt } from '../lib/format'
import { useApp } from '../store/useApp'

type Tab = 'maps' | 'interiors' | 'props' | 'wheels'
const PAGE = 48

/** Карты, интерьеры (MLO), объекты и диски из подключённых DLC. */
export function WorldPage() {
  const { catalog, loading, open3d } = useApp()
  const [tab, setTab] = useState<Tab>('maps')
  const [search, setSearch] = useState('')
  const [pack, setPack] = useState('all')
  const [page, setPage] = useState(0)

  const maps = catalog?.maps ?? []
  const interiors = catalog?.interiors ?? []
  const props = catalog?.props ?? []
  const wheels = (catalog?.wheels ?? []).filter((w) => w.kind === 'dlc')

  const list: { id: string; name: string; sourcePack: string }[] =
    tab === 'maps' ? maps : tab === 'interiors' ? interiors : tab === 'props' ? props : wheels.map((w) => ({ ...w, name: w.label }))
  const packs = useMemo(() => [...new Set(list.map((x) => x.sourcePack))].sort(), [list])
  const q = search.trim().toLowerCase()
  const filtered = list.filter((x) => (pack === 'all' || x.sourcePack === pack) && (!q || x.name.toLowerCase().includes(q)))
  const pages = Math.ceil(filtered.length / PAGE)
  const cur = Math.min(page, Math.max(0, pages - 1))
  const visible = filtered.slice(cur * PAGE, (cur + 1) * PAGE)

  const tabs: { id: Tab; label: string; count: number; icon: ReactNode }[] = [
    { id: 'maps', label: 'Карты (ymap)', count: maps.length, icon: <MapIcon size={15} /> },
    { id: 'interiors', label: 'Интерьеры (MLO)', count: interiors.length, icon: <DoorOpen size={15} /> },
    { id: 'props', label: 'Объекты', count: props.length, icon: <Box size={15} /> },
    { id: 'wheels', label: 'Диски', count: wheels.length, icon: <Disc3 size={15} /> }
  ]
  const missingPreviews = tab === 'props' ? props.filter((p) => !p.hasPreview) : []

  return (
    <div className="h-full overflow-y-auto px-8 pb-10">
      <PageHeader
        icon={<MapIcon size={18} />}
        title="Карты и интерьеры"
        subtitle="Маппинг из DLC: карты (ymap), интерьеры (MLO, комнаты, порталы), объекты и диски — со сборкой сцены в 3D."
      />
      <div className="mt-4 flex gap-1 rounded-xl border border-line bg-panel p-1">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => {
              setTab(t.id)
              setPage(0)
              setPack('all')
            }}
            className={clsx(
              'flex flex-1 items-center justify-center gap-2 rounded-lg py-2 text-[12.5px] font-medium',
              tab === t.id ? 'bg-accent text-white' : 'text-muted hover:bg-white/5 hover:text-white'
            )}
          >
            {t.icon} {t.label}
            <span className={clsx('rounded px-1.5 text-[10.5px]', tab === t.id ? 'bg-white/20' : 'bg-white/5')}>{formatInt(t.count)}</span>
          </button>
        ))}
      </div>

      <div className="mt-4 flex gap-3">
        <SearchInput value={search} onChange={(v) => { setSearch(v); setPage(0) }} placeholder="Название…" />
        <div className="w-[240px] shrink-0">
          <Select
            size="lg"
            value={pack}
            onChange={(v) => { setPack(v); setPage(0) }}
            maxHeight={380}
            options={[{ value: 'all', label: 'Все паки' }, ...packs.map((p) => ({ value: p, label: p }))]}
          />
        </div>
        <button className="btn-ghost h-12 px-5 text-[13.5px]" onClick={connectDlc}>
          <FolderOpen size={17} /> Подключить DLC
        </button>
      </div>
      <div className="mt-4 flex items-center text-[11.5px] text-muted">
        {formatInt(filtered.length)} из {formatInt(list.length)}
        {tab === 'props' && (
          <button
            className="ml-auto text-[12px] font-medium text-accent hover:text-accent-hover disabled:opacity-40"
            disabled={missingPreviews.length === 0}
            onClick={() => renderPreviews(missingPreviews.map((p) => p.id))}
          >
            Создать превью: {formatInt(missingPreviews.length)}
          </button>
        )}
      </div>

      {loading ? (
        <div className="pt-20 text-center text-muted">Чтение DLC…</div>
      ) : visible.length === 0 ? (
        <EmptyState
          hint={list.length ? 'По текущим фильтрам ничего не найдено.' : 'В подключённых DLC такого нет. Подключи пак с маппингом.'}
          action={list.length ? undefined : { label: 'Подключить DLC', onClick: connectDlc }}
        />
      ) : tab === 'maps' || tab === 'interiors' ? (
        <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3.5">
          {tab === 'maps'
            ? maps.filter((m) => visible.some((v) => v.id === m.id)).map((m) => (
                <WorldCard
                  key={m.id}
                  icon={<MapIcon size={18} />}
                  title={m.name}
                  sub={`${m.sourcePack} · ${m.file}`}
                  onOpen={() => open3d(m.id)}
                  stats={[
                    ['Объектов', formatInt(m.entities)],
                    ['В DLC', formatInt(m.resolved)],
                    ['Интерьеров', String(m.mloInstances)],
                    ['Спавн машин', String(m.carGenerators)]
                  ]}
                />
              ))
            : interiors.filter((m) => visible.some((v) => v.id === m.id)).map((m) => (
                <WorldCard
                  key={m.id}
                  icon={<DoorOpen size={18} />}
                  title={m.name}
                  sub={`${m.sourcePack} · ${m.file}`}
                  onOpen={() => open3d(m.id)}
                  stats={[
                    ['Комнат', String(m.rooms.length)],
                    ['Объектов', formatInt(m.entities)],
                    ['Порталов', String(m.portals)],
                    ['В DLC', formatInt(m.resolved)]
                  ]}
                />
              ))}
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(205px,1fr))] gap-3.5">
          {visible.map((x) => (
            <div
              key={x.id}
              role="button"
              tabIndex={0}
              onClick={() => open3d(x.id)}
              className="card-surface flex cursor-pointer flex-col p-3 transition-colors hover:border-accent/70 hover:bg-[linear-gradient(to_top,rgba(37,99,235,0.25),#141417_70%)]"
            >
              <div className="h-[130px]">
                <PreviewImage itemId={x.id} textureIndex={0} url={(x as { previewUrl?: string }).previewUrl} alt={x.name} />
              </div>
              <div className="mt-2 truncate font-mono text-[12px] text-white" title={x.name}>
                {x.name}
              </div>
              <div className="mt-1 truncate text-[11px] text-muted">{x.sourcePack}</div>
            </div>
          ))}
        </div>
      )}
      {pages > 1 && <Pagination page={cur} pages={pages} onChange={setPage} />}
    </div>
  )
}

function WorldCard({
  icon, title, sub, stats, onOpen
}: { icon: ReactNode; title: string; sub: string; stats: [string, string][]; onOpen(): void }) {
  return (
    <div className="card-surface flex flex-col p-4">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold text-white" title={title}>
            {title}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-muted" title={sub}>
            {sub}
          </div>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-4 gap-2">
        {stats.map(([k, v]) => (
          <div key={k} className="rounded-md bg-elevated px-2 py-1.5">
            <div className="text-[10px] text-muted">{k}</div>
            <div className="text-[12.5px] font-semibold text-zinc-100">{v}</div>
          </div>
        ))}
      </div>
      <button className="btn-primary mt-3 h-9 text-[12px]" onClick={onOpen}>
        <Box size={14} /> Открыть в 3D
      </button>
    </div>
  )
}
