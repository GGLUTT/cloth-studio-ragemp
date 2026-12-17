import { useMemo, useState } from 'react'
import { Car, FolderOpen } from 'lucide-react'
import type { VehicleClass } from '@shared/types'
import { VEHICLE_CLASSES, vehicleClassLabel } from '@shared/slots'
import { PageHeader } from '../components/shell/PageHeader'
import { SearchInput } from '../components/catalog/SearchInput'
import { EmptyState } from '../components/catalog/EmptyState'
import { Select } from '../components/ui/Select'
import { PreviewImage } from '../components/catalog/PreviewImage'
import { Toggle } from '../components/ui/Toggle'
import { connectDlc, renderPreviews } from '../hooks/useCatalogActions'
import { countLabel, formatInt, plural } from '../lib/format'
import { useApp } from '../store/useApp'

export function VehiclesPage() {
  const { catalog, vehicleClass, setVehicleClass, open3d, loading } = useApp()
  const [search, setSearch] = useState('')
  const [only3d, setOnly3d] = useState(false)
  const all = catalog?.vehicles ?? []

  const list = useMemo(() => {
    const q = search.trim().toLowerCase()
    return all
      .filter((v) => vehicleClass === 'all' || v.vehicleClass === vehicleClass)
      .filter((v) => !only3d || v.hasPreview)
      .filter((v) => !q || [v.spawnName, v.title, v.brand, v.sourcePack].some((x) => x.toLowerCase().includes(q)))
      .sort((a, b) => a.spawnName.localeCompare(b.spawnName))
  }, [all, vehicleClass, search, only3d])
  const missing = all.filter((v) => !v.hasPreview)

  const classOptions = [
    { value: 'all' as VehicleClass | 'all', label: 'Все классы', hint: String(all.length) },
    ...VEHICLE_CLASSES.filter((c) => all.some((v) => v.vehicleClass === c.id)).map((c) => ({
      value: c.id as VehicleClass | 'all',
      label: c.label,
      hint: String(all.filter((v) => v.vehicleClass === c.id).length)
    }))
  ]

  return (
    <div className="h-full overflow-y-auto px-8 pb-10">
      <PageHeader
        icon={<Car size={18} />}
        title="Машины"
        subtitle="Машины из подключённых DLC: название, класс, тюнинг и 3D-просмотр."
        right={<><b className="font-semibold text-zinc-200">{formatInt(all.length)}</b> {plural(all.length, ['машина', 'машины', 'машин'])}</>}
      />
      <div className="mt-4 flex gap-3">
        <SearchInput value={search} onChange={setSearch} />
        <div className="w-[270px] shrink-0">
          <Select size="lg" value={vehicleClass} onChange={setVehicleClass} options={classOptions} maxHeight={380} />
        </div>
        <button className="btn-ghost h-12 px-5 text-[13.5px]" onClick={connectDlc}>
          <FolderOpen size={17} />
          Подключить DLC
        </button>
      </div>
      <div className="mt-4 flex items-center gap-5 text-[11.5px]">
        <span className="text-muted">
          {formatInt(list.length)} из {countLabel(all.length, ['машины', 'машин', 'машин'])} · с 3D-превью{' '}
          {formatInt(all.length - missing.length)}
        </span>
        <div className="ml-auto flex items-center gap-5">
          <Toggle checked={only3d} onChange={setOnly3d} label="Только 3D-превью" />
          <button
            className="text-[12px] font-medium text-accent hover:text-accent-hover disabled:opacity-40"
            disabled={missing.length === 0}
            onClick={() => renderPreviews(missing.map((v) => v.id))}
          >
            Создать превью: {formatInt(missing.length)}
          </button>
        </div>
      </div>

      {loading ? (
        <div className="pt-20 text-center text-muted">Чтение DLC…</div>
      ) : list.length === 0 ? (
        <EmptyState
          hint={all.length ? 'По текущим фильтрам ничего не найдено.' : 'Подключи DLC с машинами (папку с dlc.rpf).'}
          action={all.length ? undefined : { label: 'Подключить DLC', onClick: connectDlc }}
        />
      ) : (
        <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3.5">
          {list.map((v) => {
            return (
              <div
                role="button"
                tabIndex={0}
                key={v.id}
                onClick={() => open3d(v.id)}
                onKeyDown={(e) => e.key === 'Enter' && open3d(v.id)}
                className="group card-surface flex cursor-pointer flex-col p-3 text-left transition-colors hover:border-accent/70 hover:bg-[linear-gradient(to_top,rgba(37,99,235,0.35),#141417_70%)]"
              >
                <div className="h-5">
                  {v.hasPreview && (
                    <span className="rounded bg-black/50 px-1.5 py-[3px] text-[9.5px] font-semibold tracking-wide text-zinc-200">
                      3D-ПРЕВЬЮ
                    </span>
                  )}
                </div>
                <div className="flex h-[150px] w-full items-center justify-center">
                  <PreviewImage itemId={v.id} textureIndex={0} url={v.previewUrl} alt={v.spawnName} />
                </div>
                <div className="mt-2 w-full truncate text-[13px] font-semibold text-white">{v.title !== v.spawnName ? v.title : v.spawnName}</div>
                <div className="mt-1 w-full truncate font-mono text-[11px] text-muted">
                  {v.spawnName}
                  {v.brand ? ` · ${v.brand}` : ''}
                </div>
                <div className="mt-3 flex w-full justify-between gap-3 text-[11.5px]">
                  <span className="text-zinc-400">{vehicleClassLabel(v.vehicleClass)}</span>
                  <span className="text-zinc-200">Тюнинг: {v.tuningCount}</span>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
