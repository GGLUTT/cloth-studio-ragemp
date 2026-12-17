import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { ChevronLeft, Info as InfoIcon, Loader2 } from 'lucide-react'
import { slotLabel, vehicleClassLabel } from '@shared/slots'
import type { ArchetypeItem, ClothingItem, InteriorItem, MapItem, VehicleItem, WheelItem } from '@shared/types'
import type { SceneKind } from '../../lib/scene'
import { formatInt } from '../../lib/format'
import { useApp } from '../../store/useApp'
import { cleanError } from '../../hooks/useBuildDlc'
import { TextureSelect } from '../catalog/TextureSelect'
import { Select } from '../ui/Select'
import { SceneViewer } from './SceneViewer'
import type { Vinyl } from './Decals'
import { loadLiveries, saveLiveries, VinylPanel, type LiverySet } from './VinylPanel'
import { Camera, Gauge, Palette } from 'lucide-react'
import { CustomTextureEditor } from './CustomTextureEditor'
import { HandlingEditor } from './HandlingEditor'

const BODY_PAINTS = ['#0d1116', '#1c1d21', '#999da0', '#f2f2f2', '#c00e1a', '#2354a1', '#155c2d', '#ffcf20', '#621276']
const WHEEL_PAINTS = ['#81827f', '#0d1116', '#c2c4c6', '#9b8c78', '#c00e1a', '#2354a1', '#ffcf20']

type Item =
  | { kind: 'clothing'; v: ClothingItem }
  | { kind: 'vehicle'; v: VehicleItem }
  | { kind: 'object'; v: ArchetypeItem }
  | { kind: 'wheel'; v: WheelItem }
  | { kind: 'map'; v: MapItem }
  | { kind: 'mlo'; v: InteriorItem }

/** Боковая панель 3D-просмотра — настоящие модели из DLC. */
export default function Preview3DModal() {
  const { preview3d, open3d, catalog, activeTexture, setTexture } = useApp()

  const item = useMemo<Item | null>(() => {
    if (!catalog || !preview3d) return null
    const id = preview3d
    const find = <T extends { id: string }>(list: T[] | undefined): T | undefined => list?.find((x) => x.id === id)
    const c = find(catalog.clothing)
    if (c) return { kind: 'clothing', v: c }
    const veh = find(catalog.vehicles)
    if (veh) return { kind: 'vehicle', v: veh }
    const a = find(catalog.props)
    if (a) return { kind: 'object', v: a }
    const w = find(catalog.wheels)
    if (w) return { kind: 'wheel', v: w }
    const m = find(catalog.maps)
    if (m) return { kind: 'map', v: m }
    const i = find(catalog.interiors)
    if (i) return { kind: 'mlo', v: i }
    return null
  }, [catalog, preview3d])

  const tex = item?.kind === 'clothing' ? (activeTexture[item.v.id] ?? 0) : 0
  const [mods, setMods] = useState<Record<string, number>>({})
  const [wheel, setWheel] = useState<string | null>(null)
  const [body, setBody] = useState<string | null>(null)
  const [wheelColor, setWheelColor] = useState<string | null>(null)
  const [white, setWhite] = useState(false)
  const [url, setUrl] = useState<string | null>(null)
  const [note, setNote] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // ливреи машины: показываем и редактируем стикеры активной
  const [livSet, setLivSetState] = useState<LiverySet | null>(null)
  const livRef = useRef<LiverySet | null>(null)
  livRef.current = livSet
  const vinyls = useMemo<Vinyl[]>(() => livSet?.list.find((l) => l.id === livSet.active)?.vinyls ?? [], [livSet])
  const [placing, setPlacing] = useState<string | null>(null)
  const [activeVinyl, setActiveVinyl] = useState<string | null>(null)
  const vinylsRef = useRef<Vinyl[]>([])
  vinylsRef.current = vinyls
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const setLivSet = (s: LiverySet): void => {
    livRef.current = s
    vinylsRef.current = s.list.find((l) => l.id === s.active)?.vinyls ?? []
    setLivSetState(s)
    if (preview3d?.startsWith('veh:')) saveLiveries(preview3d, s)
  }
  const setVinyls = (v: Vinyl[]): void => {
    const s = livRef.current
    if (!s) return
    setLivSet({ ...s, list: s.list.map((l) => (l.id === s.active ? { ...l, vinyls: v } : l)) })
  }

  useEffect(() => {
    const s = preview3d?.startsWith('veh:') ? loadLiveries(preview3d) : null
    livRef.current = s
    setLivSetState(s)
    setPlacing(null)
    setActiveVinyl(null)
  }, [preview3d])

  // клавиши для выбранного стикера: Q/E — поворот, -/= — размер, Ctrl+D — копия, Delete — удалить, M — оба борта
  useEffect(() => {
    if (!activeVinyl) return
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') return
      const list = vinylsRef.current
      const cur = list.find((v) => v.id === activeVinyl)
      if (!cur) return
      const put = (p: Partial<Vinyl>): void => setVinyls(list.map((v) => (v.id === cur.id ? { ...v, ...p } : v)))
      if (e.code === 'KeyQ') put({ angle: cur.angle - (e.shiftKey ? 1 : 5) })
      else if (e.code === 'KeyE') put({ angle: cur.angle + (e.shiftKey ? 1 : 5) })
      else if (e.key === '-' || e.key === '_') put({ size: Math.max(0.1, +(cur.size / 1.08).toFixed(3)) })
      else if (e.key === '=' || e.key === '+') put({ size: Math.min(6, +(cur.size * 1.08).toFixed(3)) })
      else if (e.code === 'KeyM') put({ mirror: !cur.mirror })
      else if (e.key === 'Delete') {
        setVinyls(list.filter((v) => v.id !== cur.id))
        setActiveVinyl(null)
      } else if (e.ctrlKey && e.code === 'KeyD') {
        e.preventDefault()
        const copy = { ...cur, id: `${cur.id.split('~')[0]}~${Date.now().toString(36)}`, mirror: false }
        setVinyls([...list, copy])
        setActiveVinyl(copy.id)
        setPlacing(copy.id)
      } else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeVinyl])

  const screenshot = async (): Promise<void> => {
    const c = canvasRef.current
    if (!c) return
    try {
      const path = await window.clothStudio.files.saveImage(c.toDataURL('image/png'), `${preview3d?.replace(/[^a-z0-9_]+/gi, '_')}.png`)
      useApp.getState().toast(`Скриншот сохранён: ${path}`, 'success')
    } catch (e) {
      useApp.getState().toast(cleanError(e), 'error')
    }
  }

  useEffect(() => {
    setMods({})
    setWheel(null)
    setBody(null)
    setWheelColor(null)
    setUrl(null)
    setNote(undefined)
  }, [preview3d])

  // запрос GLB у движка
  useEffect(() => {
    if (!preview3d || !item) return
    let alive = true
    setBusy(true)
    setError(null)
    const isVeh = item.kind === 'vehicle'
    window.clothStudio.engine
      .getModel(preview3d, tex, isVeh ? mods : undefined, isVeh ? (wheel ?? undefined) : undefined)
      .then((r) => {
        if (!alive) return
        setUrl(r.url)
        setNote(r.note || undefined)
      })
      .catch((e) => alive && setError(cleanError(e)))
      .finally(() => alive && setBusy(false))
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview3d, tex, mods, wheel, item?.kind])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') open3d(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open3d])

  const paint = useMemo(() => ({ primary: body, wheel: wheelColor }), [body, wheelColor])

  if (!item) return null
  const world = item.kind === 'map' || item.kind === 'mlo'
  const sceneKind: SceneKind =
    item.kind === 'vehicle' ? 'vehicle' : item.kind === 'clothing' ? 'clothing' : world ? 'world' : 'object'

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/70 backdrop-blur-[2px]" onClick={() => open3d(null)}>
      <div
        className={clsx(
          'flex h-full flex-col gap-4 overflow-y-auto border-l border-line bg-base p-6 animate-rise',
          world ? 'w-[min(900px,70vw)]' : 'w-[400px]'
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <button onClick={() => open3d(null)} className="btn-ghost h-9 self-start text-[12px]">
          <ChevronLeft size={15} /> Вернуться назад
        </button>

        <div className="card-surface relative shrink-0 overflow-hidden">
          <button
            onClick={() => setWhite((v) => !v)}
            className={clsx(
              'absolute right-3 top-3 z-10 rounded-md px-2 py-1 text-[10.5px] font-semibold',
              white ? 'bg-accent text-white' : 'bg-black/50 text-zinc-300 hover:text-white'
            )}
          >
            Белый фон
          </button>
          <div
            className={clsx(
              'relative',
              world ? 'h-[520px]' : 'h-[320px]',
              white ? 'bg-[radial-gradient(circle_at_50%_45%,#ffffff,#d8d8dc_75%)]' : 'bg-[radial-gradient(circle_at_50%_45%,#26262c,#0d0d0f_70%)]'
            )}
          >
            {url && !error && (
              <SceneViewer
                url={url}
                kind={sceneKind}
                frameKey={preview3d!}
                paint={item.kind === 'vehicle' ? paint : undefined}
                pad={item.kind === 'vehicle' ? 1.35 : world ? 1 : 1.05}
                vinyls={item.kind === 'vehicle' ? vinyls : undefined}
                vinylEdit={
                  item.kind === 'vehicle'
                    ? {
                        active: activeVinyl,
                        onSelect: setActiveVinyl,
                        onMove: (id, point, normal) =>
                          setVinyls(vinylsRef.current.map((v) => (v.id === id ? { ...v, position: point, normal } : v))),
                        onWheel: (id, mode, d) =>
                          setVinyls(
                            vinylsRef.current.map((v) =>
                              v.id !== id
                                ? v
                                : mode === 'rotate'
                                  ? { ...v, angle: ((v.angle - d * 5 + 540) % 360) - 180 }
                                  : { ...v, size: Math.min(6, Math.max(0.1, +(v.size * (d < 0 ? 1.08 : 1 / 1.08)).toFixed(3))) }
                            )
                          )
                      }
                    : undefined
                }
                canvasRef={canvasRef}
                onSurfaceClick={
                  item.kind === 'vehicle' && placing
                    ? (point, normal) => {
                        setVinyls(vinyls.map((v) => (v.id === placing ? { ...v, position: point, normal } : v)))
                        setActiveVinyl(placing)
                        setPlacing(null)
                      }
                    : undefined
                }
              />
            )}
            {(busy || (!url && !error)) && (
              <div className="absolute inset-0 grid place-items-center">
                <div className="flex items-center gap-2 rounded-md bg-black/60 px-3 py-1.5 text-[11.5px] text-zinc-200">
                  <Loader2 size={14} className="animate-spin" /> {world ? 'Собираю сцену из DLC…' : 'Читаю модель из DLC…'}
                </div>
              </div>
            )}
            {error && <div className="absolute inset-0 grid place-items-center p-6 text-center text-[12px] text-red-300">{error}</div>}
          </div>
          <div className="flex items-center gap-2 border-t border-line px-3 py-2 text-[10.5px] text-dim">
            <span className="flex-1 text-center">ЛКМ — вращать · колесо — зум · ПКМ — сдвиг · двойной клик — сброс</span>
            <button onClick={screenshot} title="Сохранить скриншот" className="shrink-0 rounded p-1 text-muted hover:bg-white/10 hover:text-white">
              <Camera size={14} />
            </button>
          </div>
        </div>

        {note && (
          <div className="flex items-start gap-2 rounded-lg border border-line bg-elevated px-3 py-2 text-[11.5px] text-zinc-300">
            <InfoIcon size={14} className="mt-0.5 shrink-0 text-accent" /> {note}
          </div>
        )}

        {item.kind === 'clothing' && <ClothInfo cloth={item.v} tex={tex} onTex={(i) => setTexture(item.v.id, i)} />}
        {item.kind === 'vehicle' && (
          <VehicleInfo
            vehicle={item.v}
            wheels={catalog?.wheels.filter((w) => w.id !== `vwheel:${item.v.spawnName}`) ?? []}
            body={body}
            onBody={setBody}
            wheelColor={wheelColor}
            onWheelColor={setWheelColor}
            wheel={wheel}
            onWheel={(w) => !busy && setWheel(w)}
            mods={mods}
            onMods={(m) => !busy && setMods(m)}
          />
        )}
        {item.kind === 'vehicle' && <HandlingButton vehicle={item.v} />}
        {item.kind === 'vehicle' && livSet && (
          <VinylPanel
            vehicleId={item.v.id}
            vinyls={vinyls}
            onChange={setVinyls}
            placing={placing}
            onPlacing={setPlacing}
            active={activeVinyl}
            onActive={setActiveVinyl}
            liveries={livSet}
            onLiveries={setLivSet}
            getLiveries={() => livRef.current ?? livSet}
          />
        )}
        {item.kind === 'object' && (
          <Head title={item.v.name} sub={`Объект · ${item.v.file}`}>
            <Info
              rows={[
                ['Пак', item.v.sourcePack],
                ['Текстуры', item.v.txd || '—'],
                ['Размер', size(item.v.size)],
                ['LOD-дистанция', `${Math.round(item.v.lodDist)} м`]
              ]}
            />
          </Head>
        )}
        {item.kind === 'wheel' && (
          <Head title={item.v.label} sub={`Диск · ${item.v.modelName}`}>
            <Info rows={[['Пак', item.v.sourcePack], ['Тип', item.v.kind === 'vehicle' ? 'Штатные диски машины' : 'Модель диска']]} />
          </Head>
        )}
        {item.kind === 'map' && (
          <Head title={item.v.name} sub={`Карта · ${item.v.file}`}>
            <Info
              rows={[
                ['Пак', item.v.sourcePack],
                ['Объектов', formatInt(item.v.entities)],
                ['Моделей в DLC', formatInt(item.v.resolved)],
                ['Интерьеров на карте', String(item.v.mloInstances)],
                ['Точек спавна машин', String(item.v.carGenerators)],
                ['Размер', size(item.v.size)]
              ]}
            />
          </Head>
        )}
        {item.kind === 'mlo' && (
          <Head title={item.v.name} sub={`Интерьер (MLO) · ${item.v.file}`}>
            <Info
              rows={[
                ['Пак', item.v.sourcePack],
                ['Объектов', formatInt(item.v.entities)],
                ['Моделей в DLC', formatInt(item.v.resolved)],
                ['Порталов', String(item.v.portals)],
                ['Наборов (entity sets)', String(item.v.entitySets)]
              ]}
            />
            <div className="mt-3 text-[11px] font-bold uppercase tracking-wider text-white">Комнаты · {item.v.rooms.length}</div>
            <div className="mt-2 divide-y divide-line rounded-lg border border-line text-[12px]">
              {item.v.rooms.map((r, i) => (
                <div key={i} className="flex justify-between px-3 py-1.5">
                  <span className="truncate text-zinc-200">{r.name}</span>
                  <span className="text-muted">{r.entities} объектов</span>
                </div>
              ))}
            </div>
          </Head>
        )}
      </div>
    </div>
  )
}

const size = (s: number[]): string => s.map((x) => (x >= 10 ? Math.round(x) : x.toFixed(1))).join(' × ') + ' м'

function Head({ title, sub, children }: { title: string; sub: string; children?: ReactNode }) {
  return (
    <div>
      <div className="break-all text-[15px] font-semibold text-white">{title}</div>
      <div className="mb-3 mt-1 break-all text-[12px] text-muted">{sub}</div>
      {children}
    </div>
  )
}

function HandlingButton({ vehicle }: { vehicle: VehicleItem }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="btn-ghost h-9 w-full text-[12px]" onClick={() => setOpen(true)} title="Скорость, разгон, тормоза, сцепление, подвеска — с пресетами и сравнением">
        <Gauge size={14} /> Управляемость (handling)
      </button>
      {open && <HandlingEditor vehicle={vehicle} onClose={() => setOpen(false)} />}
    </>
  )
}

function ClothInfo({ cloth, tex, onTex }: { cloth: ClothingItem; tex: number; onTex(i: number): void }) {
  const [editing, setEditing] = useState(false)
  const setItemTextures = useApp((s) => s.setItemTextures)
  return (
    <>
      <div>
        <div className="text-[15px] font-semibold text-white">{cloth.title}</div>
        <div className="mt-1 text-[12px] text-muted">
          {slotLabel(cloth.slot)} · {cloth.gender === 'male' ? 'mp_m_freemode_01' : 'mp_f_freemode_01'}
        </div>
      </div>
      <TextureSelect textures={cloth.textures} value={tex} onChange={onTex} />
      <button
        className="btn-ghost h-9 w-full text-[12px]"
        onClick={() => setEditing(true)}
        disabled={cloth.textures.length >= 26}
        title={cloth.textures.length >= 26 ? 'У вещи уже 26 расцветок — больше игра не поддерживает' : 'Наложить своё фото на эту вещь — получится новая расцветка'}
      >
        <Palette size={14} /> Своя расцветка: фото, цвет, материал
      </button>
      {editing && (
        <CustomTextureEditor
          item={cloth}
          baseTexture={tex}
          onClose={() => setEditing(false)}
          onSaved={(i, textures) => {
            setItemTextures(cloth.id, textures)
            onTex(i)
            setEditing(false)
          }}
        />
      )}
      <Info rows={[['Модель', cloth.modelFile], ['Пак', cloth.sourcePack], ['Drawable', String(cloth.drawableIndex)]]} />
    </>
  )
}

function Swatches({
  label, colors, value, onChange, stock
}: { label: string; colors: string[]; value: string | null; onChange(c: string | null): void; stock?: string }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-[52px] shrink-0 text-[12px] text-muted">{label}</span>
      <div className="flex flex-wrap gap-1.5">
        <button
          onClick={() => onChange(null)}
          title="Заводской цвет"
          className={clsx('h-6 w-6 rounded-full border-2', value === null ? 'border-white' : 'border-white/10')}
          style={{
            background: stock
              ? `linear-gradient(135deg, ${stock} 60%, rgba(255,255,255,0.25) 60%)`
              : 'conic-gradient(#2563eb,#d9a400,#1f7a4a,#c1121f,#2563eb)'
          }}
        />
        {colors.map((c) => (
          <button
            key={c}
            onClick={() => onChange(c)}
            title={c}
            className={clsx('h-6 w-6 rounded-full border-2 transition-transform hover:scale-110', value === c ? 'border-white' : 'border-white/10')}
            style={{ background: c }}
          />
        ))}
      </div>
    </div>
  )
}

function VehicleInfo({
  vehicle, wheels, body, onBody, wheelColor, onWheelColor, wheel, onWheel, mods, onMods
}: {
  vehicle: VehicleItem
  wheels: WheelItem[]
  body: string | null
  onBody(c: string | null): void
  wheelColor: string | null
  onWheelColor(c: string | null): void
  wheel: string | null
  onWheel(w: string | null): void
  mods: Record<string, number>
  onMods(m: Record<string, number>): void
}) {
  const wheelOptions = [
    { value: '', label: 'Штатные' },
    ...wheels.map((w) => ({ value: w.id, label: w.label, hint: w.kind === 'vehicle' ? w.sourcePack : w.modelName }))
  ]
  return (
    <>
      <div>
        <div className="text-[15px] font-semibold text-white">{vehicle.spawnName}</div>
        <div className="mt-1 text-[12px] text-muted">
          {vehicleClassLabel(vehicle.vehicleClass)} · {vehicle.title}
          {vehicle.brand && vehicle.brand.toLowerCase() !== vehicle.title.toLowerCase() ? ` · ${vehicle.brand}` : ''}
        </div>
      </div>

      <div className="space-y-2">
        <Swatches label="Кузов" colors={BODY_PAINTS} value={body} onChange={onBody} stock={vehicle.colorHex?.[0]} />
        <Swatches label="Диски" colors={WHEEL_PAINTS} value={wheelColor} onChange={onWheelColor} stock={vehicle.colorHex?.[3]} />
      </div>

      <div>
        <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-white">Диски</div>
        <Select size="sm" value={wheel ?? ''} onChange={(v) => onWheel(v || null)} options={wheelOptions} maxHeight={320} />
        {wheels.filter((w) => w.kind === 'dlc').length === 0 && (
          <div className="mt-1.5 text-[11px] text-dim">
            Подключи DLC с дисками — они появятся в списке. Сейчас можно примерить штатные диски других машин.
          </div>
        )}
      </div>

      {vehicle.mods.length > 0 && (
        <div>
          <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-white">Тюнинг</div>
          <div className="space-y-2">
            {vehicle.mods.map((g) => (
              <div key={g.type} className="flex items-center gap-3">
                <span className="w-[120px] shrink-0 truncate text-[12px] text-muted" title={g.label}>
                  {g.label}
                </span>
                <div className="min-w-0 flex-1">
                  <Select
                    size="sm"
                    value={mods[g.type] ?? -1}
                    onChange={(v) => {
                      const next = { ...mods }
                      if (v < 0) delete next[g.type]
                      else next[g.type] = v
                      onMods(next)
                    }}
                    options={[
                      { value: -1, label: 'Штатно' },
                      ...g.options.map((o) => ({ value: o.index, label: o.label, hint: o.modelName !== o.label ? o.modelName : undefined }))
                    ]}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <Info rows={[['Модель', vehicle.spawnName], ['Пак', vehicle.sourcePack], ['Тюнинг', String(vehicle.tuningCount)]]} />
    </>
  )
}

function Info({ rows }: { rows: [string, string][] }) {
  return (
    <div className="divide-y divide-line border-y border-line text-[12px]">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-4 py-2.5">
          <span className="text-muted">{k}</span>
          <span className="truncate font-mono text-white">{v}</span>
        </div>
      ))}
    </div>
  )
}
