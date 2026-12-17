import { useRef, useState } from 'react'
import { Copy, Gamepad2, Lock } from 'lucide-react'
import clsx from 'clsx'
import { Car, Crosshair, FlipHorizontal2, ImagePlus, Layers, Plus, Trash2 } from 'lucide-react'
import { imageToTexture } from '../../lib/mapCoords'
import { cleanError } from '../../hooks/useBuildDlc'
import { useApp } from '../../store/useApp'
import { decalRegistry, type Vinyl } from './Decals'
import type { VinylLiveryExport, VinylSticker } from '@shared/types'

const key = (vehicleId: string): string => `cs.vinyl.${vehicleId}`

export function loadVinyls(vehicleId: string): Vinyl[] {
  try {
    return JSON.parse(localStorage.getItem(key(vehicleId)) ?? '[]')
  } catch {
    return []
  }
}
export function saveVinyls(vehicleId: string, v: Vinyl[]): void {
  try {
    localStorage.setItem(key(vehicleId), JSON.stringify(v))
  } catch {
    /* пусто */
  }
}

/** Ливрея машины: своё название (так она называется в тюнинге) и свой набор стикеров */
export interface Livery {
  id: string
  name: string
  vinyls: Vinyl[]
}
export interface LiverySet {
  active: string
  list: Livery[]
}

const setKey = (vehicleId: string): string => `cs.liveries.${vehicleId}`
const uid = (p: string): string => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

export function newLivery(name: string, vinyls: Vinyl[] = []): Livery {
  return { id: uid('lv'), name, vinyls }
}

/** Ливреи машины. Старый одиночный набор стикеров переезжает в «Ливрея 1». */
export function loadLiveries(vehicleId: string): LiverySet {
  try {
    const s = JSON.parse(localStorage.getItem(setKey(vehicleId)) ?? 'null') as LiverySet | null
    if (s?.list?.length) return s.list.some((l) => l.id === s.active) ? s : { ...s, active: s.list[0].id }
  } catch {
    /* пусто */
  }
  const first = newLivery('Ливрея 1', loadVinyls(vehicleId))
  return { active: first.id, list: [first] }
}
export function saveLiveries(vehicleId: string, s: LiverySet): void {
  try {
    localStorage.setItem(setKey(vehicleId), JSON.stringify(s))
  } catch {
    /* пусто */
  }
}

/** Копия ливреи: у стикеров новые id — сетки разных ливрей не должны путаться */
function cloneLivery(l: Livery, name: string): Livery {
  return newLivery(
    name,
    l.vinyls.map((v) => ({ ...v, id: `${v.id.split('~')[0]}~${Math.random().toString(36).slice(2, 9)}` }))
  )
}

/** Ждём, пока стикеры ливреи спроецируются на кузов (их сетки появятся в реестре) */
async function waitDecals(vinyls: Vinyl[], timeoutMs = 20000): Promise<void> {
  const keys = vinyls.filter((v) => v.position).flatMap((v) => (v.mirror && !v.wrap ? [`${v.id}:false`, `${v.id}:true`] : [`${v.id}:false`]))
  const t0 = performance.now()
  while (!keys.every((k) => decalRegistry.has(k))) {
    if (performance.now() - t0 > timeoutMs) throw new Error('Не дождался проекции стикеров на кузов')
    await new Promise((r) => setTimeout(r, 120))
  }
  await new Promise((r) => setTimeout(r, 150)) // последний кадр — пусть сетки обновятся
}

/** Винилы и стикеры: загрузить картинку → «Поставить» → клик по кузову. */
/** Сетки наклеек: three.js (Y вверх) → координаты модели GTA (Z вверх), UV — в DirectX (V сверху) */
function collectStickers(vinyls: Vinyl[]): VinylSticker[] {
  const res: VinylSticker[] = []
  for (const v of vinyls) {
    if (!v.position || !v.rawPath || !v.texWidth || !v.texHeight) continue
    for (const mirrored of v.mirror ? [false, true] : [false]) {
      const geoms = decalRegistry.get(`${v.id}:${mirrored}`) ?? []
      const positions: number[] = []
      const normals: number[] = []
      const uvs: number[] = []
      for (const g of geoms) {
        const p = g.attributes.position.array
        const n = g.attributes.normal.array
        const uv = g.attributes.uv.array
        for (let i = 0; i < g.attributes.position.count; i++) {
          positions.push(p[i * 3], -p[i * 3 + 2], p[i * 3 + 1])
          normals.push(n[i * 3], -n[i * 3 + 2], n[i * 3 + 1])
          const u = uv[i * 2]
          uvs.push(mirrored ? 1 - u : u, 1 - uv[i * 2 + 1])
        }
      }
      if (positions.length) res.push({ rawPath: v.rawPath, width: v.texWidth, height: v.texHeight, positions, normals, uvs })
    }
  }
  return res
}

export function VinylPanel({
  vehicleId, vinyls, onChange, placing, onPlacing, active, onActive, liveries, onLiveries, getLiveries
}: {
  vehicleId: string
  vinyls: Vinyl[]
  onChange(v: Vinyl[]): void
  liveries: LiverySet
  onLiveries(s: LiverySet): void
  /** актуальное состояние (во время выгрузки переключаем ливреи по очереди) */
  getLiveries(): LiverySet
  placing: string | null
  onPlacing(id: string | null): void
  active: string | null
  onActive(id: string | null): void
}) {
  const file = useRef<HTMLInputElement>(null)
  const toast = useApp((s) => s.toast)

  const upload = async (files: FileList | null): Promise<void> => {
    const added: Vinyl[] = []
    for (const f of Array.from(files ?? [])) {
      try {
        const t = await imageToTexture(f, 2048) // ливрея на весь кузов — нужен запас по разрешению
        const r = await window.clothStudio.map.importPhoto(f.name, t.width, t.height, t.rgba, t.png)
        added.push({ id: r.id, url: r.url, rawPath: r.rawPath, texWidth: t.width, texHeight: t.height, aspect: t.aspect, position: null, normal: [0, 0, 1], size: 0.8, angle: 0, opacity: 1, mirror: false })
      } catch (e) {
        toast(`${f.name}: ${cleanError(e)}`, 'error')
      }
    }
    if (added.length) {
      onChange([...vinyls, ...added])
      onPlacing(added[added.length - 1].id)
    }
  }

  const patch = (id: string, p: Partial<Vinyl>): void => onChange(vinyls.map((v) => (v.id === id ? { ...v, ...p } : v)))
  const [busy, setBusy] = useState<string | null>(null)
  const current = liveries.list.find((l) => l.id === liveries.active) ?? liveries.list[0]
  const placedCount = (l: Livery): number => l.vinyls.filter((v) => v.position && v.rawPath).length

  const setLiveries = (patch: Partial<LiverySet>): void => onLiveries({ ...getLiveries(), ...patch })
  const switchTo = (id: string): void => {
    onPlacing(null)
    onActive(null)
    setLiveries({ active: id })
  }
  const addLivery = (copyOf?: Livery): void => {
    const s = getLiveries()
    const name = copyOf ? `${copyOf.name} (копия)` : `Ливрея ${s.list.length + 1}`
    const l = copyOf ? cloneLivery(copyOf, name) : newLivery(name)
    onPlacing(null)
    onActive(null)
    onLiveries({ active: l.id, list: [...s.list, l] })
  }
  const removeLivery = (id: string): void => {
    const s = getLiveries()
    const l = s.list.find((x) => x.id === id)
    if (!l) return
    if (l.vinyls.length > 0 && !window.confirm(`Удалить ливрею «${l.name}» со всеми стикерами (${l.vinyls.length})?`)) return
    const list = s.list.filter((x) => x.id !== id)
    const next = list.length ? list : [newLivery('Ливрея 1')]
    onActive(null)
    onLiveries({ active: s.active === id ? next[0].id : s.active, list: next })
  }
  const rename = (name: string): void => {
    const s = getLiveries()
    onLiveries({ ...s, list: s.list.map((l) => (l.id === s.active ? { ...l, name: name.slice(0, 30) } : l)) })
  }

  /** «Вшить» — только текущая ливрея */
  const bakeCurrent = async (): Promise<void> => {
    const stickers = collectStickers(vinyls)
    if (stickers.length === 0) {
      toast(vinyls.some((v) => v.position && !v.rawPath) ? 'Загрузи стикеры заново — старые сохранены без исходной картинки' : 'Сначала поставь стикер на кузов', 'error')
      return
    }
    try {
      const job = await window.clothStudio.engine.buildVinyl(vehicleId, current.name, stickers, true)
      useApp.getState().upsertJob(job)
      toast('Вшиваю винил в кузов — прогресс в «Выгрузках»')
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  /**
   * Все ливреи одним паком. Сетки стикеров есть только у показанной ливреи — поэтому показываем ливреи
   * по очереди, ждём проекцию и собираем; в конце возвращаем ту, что была открыта.
   */
  const exportAll = async (): Promise<void> => {
    const start = getLiveries()
    const todo = start.list.filter((l) => placedCount(l) > 0)
    if (todo.length === 0) {
      toast(start.list.some((l) => l.vinyls.some((v) => v.position && !v.rawPath)) ? 'Загрузи стикеры заново — старые сохранены без исходной картинки' : 'Сначала поставь стикер на кузов', 'error')
      return
    }
    const names = todo.map((l) => l.name.trim() || 'Ливрея')
    if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) {
      toast('У ливрей одинаковые названия — в тюнинге их не отличить. Переименуй.', 'error')
      return
    }
    onPlacing(null)
    onActive(null)
    const out: VinylLiveryExport[] = []
    try {
      for (let i = 0; i < todo.length; i++) {
        const l = todo[i]
        setBusy(`Готовлю ${i + 1} из ${todo.length}: «${l.name}»`)
        if (getLiveries().active !== l.id) setLiveries({ active: l.id })
        await waitDecals(l.vinyls)
        const stickers = collectStickers(l.vinyls)
        if (stickers.length) out.push({ label: l.name.trim() || `Ливрея ${i + 1}`, stickers })
      }
      if (out.length === 0) throw new Error('Стикеры не легли на кузов')
      const job = await window.clothStudio.engine.buildVinyl(vehicleId, out[0].label, [], false, out)
      useApp.getState().upsertJob(job)
      toast(`Выгружаю ливрей: ${out.length} — прогресс в «Выгрузках»`)
    } catch (e) {
      toast(cleanError(e), 'error')
    } finally {
      setBusy(null)
      if (getLiveries().active !== start.active) setLiveries({ active: start.active })
    }
  }

  return (
    <div>
      <div className="mb-3 rounded-lg border border-line bg-elevated p-2.5">
        <div className="mb-2 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-white">
            <Layers size={13} /> Ливреи · {liveries.list.length}
          </span>
          <button className="btn-ghost h-7 px-2 text-[11px]" onClick={() => addLivery()} disabled={!!busy} title="Новая пустая ливрея">
            <Plus size={13} /> Новая
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {liveries.list.map((l) => (
            <button
              key={l.id}
              disabled={!!busy}
              onClick={() => switchTo(l.id)}
              className={clsx(
                'max-w-full truncate rounded-md border px-2 py-1 text-[11px]',
                l.id === liveries.active ? 'border-accent bg-accent/15 text-white' : 'border-line bg-base text-zinc-300 hover:text-white'
              )}
              title={`Показать и редактировать · стикеров: ${l.vinyls.length}`}
            >
              {l.name || 'Без названия'} <span className="text-dim">· {placedCount(l)}</span>
            </button>
          ))}
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <input
            value={current.name}
            onChange={(e) => rename(e.target.value)}
            disabled={!!busy}
            placeholder="Название в тюнинге"
            title="Название ливреи — так она будет называться в тюнинге"
            className="h-7 min-w-0 flex-1 rounded border border-line bg-base px-2 text-[11.5px] text-white outline-none focus:border-accent"
          />
          <button className="btn-ghost h-7 px-2 text-[11px]" disabled={!!busy} onClick={() => addLivery(current)} title="Копия ливреи — чтобы сделать вариант">
            <Copy size={12} />
          </button>
          <button className="btn-ghost h-7 px-2 text-[11px] hover:text-red-300" disabled={!!busy} onClick={() => removeLivery(current.id)} title="Удалить ливрею">
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-bold uppercase tracking-wider text-white">Стикеры ливреи</span>
        <button className="btn-ghost h-7 px-2 text-[11px]" onClick={() => file.current?.click()}>
          <ImagePlus size={13} /> Загрузить
        </button>
        <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => upload(e.target.files)} />
      </div>
      {placing && (
        <div className="mb-2 rounded-md bg-accent/15 px-2 py-1.5 text-[11px] text-accent">Кликни по кузову, куда поставить стикер</div>
      )}
      {!placing && active && (
        <div className="mb-2 rounded-md border border-line bg-base px-2 py-1.5 text-[10.5px] leading-relaxed text-muted">
          <b className="text-zinc-200">Тяни стикер мышью</b> — едет по кузову · <b className="text-zinc-200">Shift + колесо</b> — поворот ·{' '}
          <b className="text-zinc-200">Alt + колесо</b> — размер · Q/E — поворот · −/+ — размер · M — оба борта · Ctrl+D — копия · Delete
        </div>
      )}
      {vinyls.length === 0 && (
        <div className="text-[11px] text-dim">PNG с прозрачностью — лучше всего. Стикер ложится по форме кузова.</div>
      )}
      <div className="space-y-2">
        {vinyls.map((v) => (
          <div
            key={v.id}
            onClick={() => onActive(v.id)}
            className={clsx('cursor-pointer rounded-lg border p-2', placing === v.id || active === v.id ? 'border-accent bg-accent/5' : 'border-line bg-elevated')}
          >
            <div className="flex items-center gap-2">
              <img src={v.url} alt="" className="h-10 w-14 rounded bg-black/40 object-contain" />
              <div className="flex flex-1 flex-wrap gap-1">
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    onPlacing(null)
                    patch(v.id, v.wrap ? { wrap: false, position: null } : { wrap: true, position: [0, 0, 0], mirror: false })
                  }}
                  className={clsx('flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px]', v.wrap ? 'bg-accent text-white' : 'bg-white/5 text-zinc-300 hover:text-white')}
                  title="Обтянуть картинкой весь кузов: вдоль машины и от порога до крыши, на обоих бортах"
                >
                  <Car size={11} /> Весь кузов
                </button>
                {!v.wrap && (<>
                <button
                  onClick={() => onPlacing(placing === v.id ? null : v.id)}
                  className={clsx('flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px]', placing === v.id ? 'bg-accent text-white' : 'bg-white/5 text-zinc-300 hover:text-white')}
                >
                  <Crosshair size={11} /> {v.position ? 'Переставить' : 'Поставить'}
                </button>
                <button
                  onClick={() => patch(v.id, { mirror: !v.mirror })}
                  className={clsx('flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px]', v.mirror ? 'bg-accent/20 text-accent' : 'bg-white/5 text-zinc-300 hover:text-white')}
                  title="Отразить на другой борт"
                >
                  <FlipHorizontal2 size={11} /> Оба борта
                </button>
                </>)}
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    const copy = { ...v, id: `${v.id.split('~')[0]}~${Date.now().toString(36)}`, mirror: false }
                    onChange([...vinyls, copy])
                    onActive(copy.id)
                    onPlacing(copy.id)
                  }}
                  className="flex items-center gap-1 rounded bg-white/5 px-1.5 py-0.5 text-[10.5px] text-zinc-300 hover:text-white"
                  title="Дублировать (Ctrl+D) — затем кликни, куда поставить копию"
                >
                  <Copy size={11} /> Копия
                </button>
                <button onClick={() => onChange(vinyls.filter((x) => x.id !== v.id))} className="rounded bg-white/5 px-1.5 py-0.5 text-zinc-400 hover:text-red-300" title="Удалить">
                  <Trash2 size={11} />
                </button>
              </div>
            </div>
            {v.wrap ? (
              <div className="mt-1.5 text-[10.5px] leading-snug text-dim">
                Обтягивает весь кузов · {v.texWidth}×{v.texHeight} px · лучше всего картинка ~2:1 (длинная)
              </div>
            ) : (
              <>
                <Slider label="Размер" value={v.size} min={0.1} max={6} step={0.05} unit="м" onChange={(x) => patch(v.id, { size: x })} />
                <Slider label="Поворот" value={v.angle} min={-180} max={180} step={1} unit="°" onChange={(x) => patch(v.id, { angle: x })} />
              </>
            )}
            <Slider label="Прозрачность" value={v.opacity} min={0.1} max={1} step={0.05} onChange={(x) => patch(v.id, { opacity: x })} />
          </div>
        ))}
      </div>
      {liveries.list.some((l) => l.vinyls.some((v) => v.position)) && (
        <div className="mt-3 rounded-lg border border-line bg-elevated p-2.5">
          <button className="btn-primary h-9 w-full text-[12px]" onClick={exportAll} disabled={!!busy}>
            <Gamepad2 size={15} /> {busy ?? `Выгрузить в игру все ливреи (${liveries.list.filter((l) => placedCount(l) > 0).length})`}
          </button>
          <button
            className="btn-ghost mt-1.5 h-9 w-full text-[12px]"
            onClick={bakeCurrent}
            disabled={!!busy || placedCount(current) === 0}
            title="Стикеры текущей ливреи станут частью модели кузова — видны всегда, без тюнинга"
          >
            <Lock size={14} /> Вшить «{current.name}» в кузов навсегда
          </button>
          <p className="mt-1.5 text-[10.5px] leading-snug text-dim">
            Все ливреи собираются в один пак — в игре это пункты «Ливрея» в тюнинге (слот 48) по порядку списка.
            Повторная выгрузка заменяет прошлые ливреи Cloth Studio — правь и выгружай снова.
            Как это выглядит в игре: подключи собранный пак и выбери ливрею в «Тюнинг → Ливрея».
            Прозрачность ползунком в игру не переносится — используй PNG с прозрачностью.
          </p>
        </div>
      )}
    </div>
  )
}

function Slider({ label, value, min, max, step, unit, onChange }: { label: string; value: number; min: number; max: number; step: number; unit?: string; onChange(v: number): void }) {
  return (
    <label className="mt-1.5 flex items-center gap-2 text-[10.5px] text-muted">
      <span className="w-[74px] shrink-0">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="h-1 min-w-0 flex-1 accent-[#2563eb]" />
      <span className="w-10 shrink-0 text-right font-mono text-zinc-300">
        {step < 1 ? value.toFixed(2) : Math.round(value)}
        {unit}
      </span>
    </label>
  )
}
