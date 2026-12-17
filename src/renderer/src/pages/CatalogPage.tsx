import { useCallback, useMemo, type ReactNode } from 'react'
import clsx from 'clsx'
import { Box, Check, FolderOpen, Grid2x2, Grid3x3, LayoutGrid } from 'lucide-react'
import { SLOTS } from '@shared/slots'
import { ClothingCard } from '../components/catalog/ClothingCard'
import { ActionBar } from '../components/catalog/ActionBar'
import { EmptyState } from '../components/catalog/EmptyState'
import { Pagination } from '../components/catalog/Pagination'
import { SearchInput } from '../components/catalog/SearchInput'
import { PageHeader } from '../components/shell/PageHeader'
import { Select } from '../components/ui/Select'
import { Toggle } from '../components/ui/Toggle'
import { useBuildDlc } from '../hooks/useBuildDlc'
import { connectDlc, renderPreviews } from '../hooks/useCatalogActions'
import { countLabel, formatInt, plural } from '../lib/format'
import { filterClothing, useApp, type SlotFilter } from '../store/useApp'

const PAGE_SIZE = { dense: 42, large: 24 } as const

/**
 * Один компонент на два экрана:
 *  mode="catalog" — весь каталог;
 *  mode="pack"    — только выбранные вещи («В паке»).
 */
export function CatalogPage({ mode }: { mode: 'catalog' | 'pack' }) {
  const s = useApp()
  const build = useBuildDlc()
  const all = s.catalog?.clothing ?? []
  const selectedSet = useMemo(() => new Set(s.selected), [s.selected])

  // база: весь каталог или только пак (в порядке добавления)
  const base = useMemo(() => {
    if (mode === 'catalog') return all
    const byId = new Map(all.map((i) => [i.id, i]))
    return s.selected.map((id) => byId.get(id)).filter((i): i is NonNullable<typeof i> => !!i)
  }, [mode, all, s.selected])

  const filters = { gender: s.gender, slot: s.slot, search: s.search, only3d: s.only3d }
  const filtered = useMemo(
    () => filterClothing(base, filters),
    [base, s.gender, s.slot, s.search, s.only3d]
  )
  const baseCount = useMemo(
    () => base.filter((i) => s.gender === 'all' || i.gender === s.gender).length,
    [base, s.gender]
  )
  const missingPreviews = useMemo(
    () => filterClothing(all, { ...filters, only3d: false }).filter((i) => !i.hasPreview),
    [all, s.gender, s.slot, s.search]
  )
  const withPreview = filtered.filter((i) => i.hasPreview).length

  const pageSize = PAGE_SIZE[s.gridMode]
  const pages = Math.ceil(filtered.length / pageSize)
  const page = Math.min(s.page, Math.max(0, pages - 1))
  const visible = filtered.slice(page * pageSize, (page + 1) * pageSize)

  const slotOptions = useMemo(
    () => [
      { value: 'all' as SlotFilter, label: 'Все категории' },
      ...SLOTS.map((x) => ({ value: x.slot as SlotFilter, label: x.label, hint: x.slot }))
    ],
    []
  )

  const onToggle = useCallback((id: string) => useApp.getState().toggle(id), [])
  const onTexture = useCallback((id: string, i: number) => useApp.getState().setTexture(id, i), [])
  const onOpen3d = useCallback((id: string) => useApp.getState().open3d(id), [])

  const renderMissing = (): Promise<void> => renderPreviews(missingPreviews.map((i) => i.id))

  const isPack = mode === 'pack'
  const allVisibleSelected = visible.length > 0 && visible.every((i) => selectedSet.has(i.id))

  return (
    <div className="relative flex h-full flex-col">
      <div className="flex-1 overflow-y-auto px-8 pb-32">
        <PageHeader
          icon={isPack ? <Check size={18} strokeWidth={3} /> : <LayoutGrid size={18} />}
          title={isPack ? 'Вещи в паке' : 'Каталог одежды'}
          subtitle={
            isPack
              ? 'Все расцветки этих вещей войдут в сборку DLC.'
              : 'Выбирай вещи, проверяй расцветки и собирай свой пак.'
          }
          right={
            <>
              <b className="font-semibold text-zinc-200">{formatInt(all.length)}</b> {plural(all.length, ['модель', 'модели', 'моделей'])}
              <span className="ml-4">
                <b className="font-semibold text-zinc-200">{s.catalog?.packs ?? 0}</b>{' '}
                {plural(s.catalog?.packs ?? 0, ['пак', 'пака', 'паков'])}
              </span>
            </>
          }
        />

        {/* тулбар */}
        <div className="mt-4 flex items-center gap-3">
          <SearchInput value={s.search} onChange={s.setSearch} />
          <div className="w-[270px] shrink-0">
            <Select value={s.slot} onChange={s.setSlot} options={slotOptions} maxHeight={360} size="lg" />
          </div>
          <button className="btn-ghost h-12 px-5 text-[13.5px]" onClick={connectDlc}>
            <FolderOpen size={17} />
            Подключить DLC
          </button>
          <button className="btn-primary h-12 px-6 text-[13.5px]" onClick={build} disabled={s.selected.length === 0}>
            <Box size={17} />
            Собрать DLC
          </button>
        </div>

        {/* саб-тулбар */}
        <div className="mt-4 flex items-center gap-5 text-[11.5px]">
          <span className="text-muted">
            {formatInt(filtered.length)} из {countLabel(baseCount, ['вещи', 'вещей', 'вещей'])} · с 3D-превью{' '}
            {formatInt(withPreview)}
          </span>
          <div className="ml-auto flex items-center gap-5">
            <Toggle checked={s.only3d} onChange={s.setOnly3d} label="Только 3D-превью" />
            <button
              className="text-[12px] font-medium text-accent hover:text-accent-hover disabled:opacity-40"
              disabled={missingPreviews.length === 0}
              onClick={renderMissing}
              title="Фоновый рендер PNG для вещей без превью"
            >
              Создать превью: {formatInt(missingPreviews.length)}
            </button>
            {isPack ? (
              <button className="link-btn" disabled={allVisibleSelected} onClick={() => s.addMany(visible.map((i) => i.id))}>
                Выбрать показанные
              </button>
            ) : (
              <button className="link-btn" disabled={filtered.length === 0} onClick={() => s.addMany(filtered.map((i) => i.id))}>
                Выбрать все по фильтрам
              </button>
            )}
            <button
              className="link-btn"
              disabled={!filtered.some((i) => selectedSet.has(i.id))}
              onClick={() => s.removeMany(filtered.map((i) => i.id))}
            >
              Снять выбор
            </button>
            <button
              className="link-btn"
              disabled={s.selected.length === 0}
              onClick={() => {
                const n = s.selected.length
                s.setSelected([])
                s.toast(`Выделение снято со всех вещей (${n})`)
              }}
              title="Снять выделение со всех вещей пака — во всех категориях и у обоих полов"
            >
              Снять всё{s.selected.length ? ` (${s.selected.length})` : ''}
            </button>
            <div className="flex items-center gap-1">
              <GridBtn active={s.gridMode === 'large'} onClick={() => s.setGridMode('large')} title="Крупные карточки">
                <Grid2x2 size={15} />
              </GridBtn>
              <GridBtn active={s.gridMode === 'dense'} onClick={() => s.setGridMode('dense')} title="Плотная сетка">
                <Grid3x3 size={15} />
              </GridBtn>
            </div>
          </div>
        </div>

        {/* сетка */}
        {s.loading ? (
          <div className="pt-20 text-center text-muted">Чтение DLC…</div>
        ) : visible.length === 0 ? (
          all.length === 0 ? (
            <EmptyState
              hint={
                (s.catalog?.vehicles.length ?? 0) > 0
                  ? `В подключённых DLC нет одежды (найдено машин: ${s.catalog!.vehicles.length} — они во вкладке «Машины»). Подключи пак одежды.`
                  : 'Подключи DLC: папку пака с dlc.rpf, папку с несколькими паками или распакованные файлы.'
              }
              action={{ label: 'Подключить DLC', onClick: connectDlc }}
            />
          ) : (
            <EmptyState
              hint={
                isPack && s.selected.length === 0
                  ? 'Выбери вещи в каталоге или загрузи список в разделе «Мой пак».'
                  : 'По текущим фильтрам ничего не найдено.'
              }
              onReset={s.resetFilters}
            />
          )
        ) : (
          <>
            <div
              className={clsx(
                'mt-4 grid gap-3.5',
                s.gridMode === 'dense'
                  ? 'grid-cols-[repeat(auto-fill,minmax(205px,1fr))]'
                  : 'grid-cols-[repeat(auto-fill,minmax(280px,1fr))]'
              )}
            >
              {visible.map((item) => (
                <ClothingCard
                  key={item.id}
                  item={item}
                  dense={s.gridMode === 'dense'}
                  selected={selectedSet.has(item.id)}
                  textureIndex={s.activeTexture[item.id] ?? 0}
                  onToggle={onToggle}
                  onTexture={onTexture}
                  onOpen3d={onOpen3d}
                />
              ))}
            </div>
            <Pagination page={page} pages={pages} onChange={s.setPage} />
          </>
        )}
      </div>

      <ActionBar />
    </div>
  )
}

function GridBtn({
  active, onClick, title, children
}: { active: boolean; onClick(): void; title: string; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className={clsx(
        'grid h-7 w-7 place-items-center rounded-md transition-colors',
        active ? 'bg-elevated text-white' : 'text-dim hover:text-zinc-300'
      )}
    >
      {children}
    </button>
  )
}
