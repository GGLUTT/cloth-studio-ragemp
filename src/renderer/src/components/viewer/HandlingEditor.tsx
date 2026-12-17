import { useEffect, useMemo, useState } from 'react'
import clsx from 'clsx'
import { Gauge, Loader2, RotateCcw, Save, X } from 'lucide-react'
import type { VehicleItem } from '@shared/types'
import { cleanError } from '../../hooks/useBuildDlc'
import { useApp } from '../../store/useApp'

interface Meta {
  label: string
  hint: string
  min: number
  max: number
  step: number
}

/** Понятные названия и разумные пределы основных полей CHandlingData */
const FIELDS: Record<string, Meta> = {
  fInitialDriveMaxFlatVel: { label: 'Макс. скорость', hint: 'Предел скорости на прямой (≈ км/ч ÷ 0.82 в игре)', min: 50, max: 500, step: 1 },
  fInitialDriveForce: { label: 'Разгон (сила двигателя)', hint: 'Чем больше, тем быстрее разгон', min: 0.05, max: 2, step: 0.005 },
  nInitialDriveGears: { label: 'Передач', hint: 'Количество передач', min: 1, max: 10, step: 1 },
  fDriveInertia: { label: 'Отклик двигателя', hint: 'Как быстро набираются обороты', min: 0.1, max: 2, step: 0.01 },
  fClutchChangeRateScaleUpShift: { label: 'Переключение вверх', hint: 'Скорость переключения передач вверх', min: 0.5, max: 10, step: 0.1 },
  fClutchChangeRateScaleDownShift: { label: 'Переключение вниз', hint: 'Скорость переключения передач вниз', min: 0.5, max: 10, step: 0.1 },
  fDriveBiasFront: { label: 'Привод', hint: '0 — задний, 0.5 — полный, 1 — передний', min: 0, max: 1, step: 0.01 },
  fBrakeForce: { label: 'Тормоза', hint: 'Сила торможения', min: 0.1, max: 10, step: 0.05 },
  fBrakeBiasFront: { label: 'Баланс тормозов', hint: 'Доля торможения на передней оси', min: 0, max: 1, step: 0.01 },
  fHandBrakeForce: { label: 'Ручник', hint: 'Сила ручного тормоза', min: 0, max: 5, step: 0.05 },
  fSteeringLock: { label: 'Угол руля', hint: 'Максимальный поворот колёс, градусы', min: 20, max: 75, step: 0.5 },
  fTractionCurveMax: { label: 'Сцепление (макс)', hint: 'Сцепление шин в повороте', min: 0.5, max: 5, step: 0.01 },
  fTractionCurveMin: { label: 'Сцепление (мин)', hint: 'Сцепление при пробуксовке', min: 0.5, max: 5, step: 0.01 },
  fTractionCurveLateral: { label: 'Боковое сцепление', hint: 'Угол заноса, при котором шина держит', min: 5, max: 40, step: 0.1 },
  fTractionBiasFront: { label: 'Баланс сцепления', hint: 'Доля сцепления на передней оси', min: 0.2, max: 0.8, step: 0.01 },
  fLowSpeedTractionLossMult: { label: 'Пробуксовка на старте', hint: 'Больше — легче сорвать колёса', min: 0, max: 3, step: 0.01 },
  fTractionLossMult: { label: 'Потеря сцепления на бездорожье', hint: 'Как сильно скользит вне асфальта', min: 0, max: 3, step: 0.01 },
  fMass: { label: 'Масса, кг', hint: 'Вес машины', min: 300, max: 12000, step: 10 },
  fInitialDragCoeff: { label: 'Сопротивление воздуха', hint: 'Больше — ниже максимальная скорость', min: 1, max: 100, step: 0.1 },
  fSuspensionForce: { label: 'Жёсткость подвески', hint: 'Больше — жёстче', min: 0.5, max: 5, step: 0.01 },
  fSuspensionCompDamp: { label: 'Сжатие амортизаторов', hint: 'Демпфирование при сжатии', min: 0.1, max: 3, step: 0.01 },
  fSuspensionReboundDamp: { label: 'Отбой амортизаторов', hint: 'Демпфирование при отбое', min: 0.1, max: 4, step: 0.01 },
  fSuspensionRaise: { label: 'Клиренс', hint: 'Подъём (+) или занижение (−) подвески, м', min: -0.15, max: 0.15, step: 0.001 },
  fSuspensionBiasFront: { label: 'Баланс подвески', hint: 'Доля жёсткости на передней оси', min: 0.2, max: 0.8, step: 0.01 },
  fAntiRollBarForce: { label: 'Стабилизатор', hint: 'Меньше крен в поворотах', min: 0, max: 3, step: 0.01 },
  fCollisionDamageMult: { label: 'Урон от столкновений', hint: 'Множитель урона', min: 0, max: 3, step: 0.01 },
  fDeformationDamageMult: { label: 'Деформация кузова', hint: 'Как сильно мнётся', min: 0, max: 3, step: 0.01 },
  fEngineDamageMult: { label: 'Урон двигателю', hint: 'Множитель урона двигателя', min: 0, max: 3, step: 0.01 },
  fWeaponDamageMult: { label: 'Урон от оружия', hint: 'Множитель урона от выстрелов', min: 0, max: 3, step: 0.01 }
}

const GROUPS: { title: string; fields: string[] }[] = [
  { title: 'Двигатель', fields: ['fInitialDriveMaxFlatVel', 'fInitialDriveForce', 'nInitialDriveGears', 'fDriveInertia', 'fClutchChangeRateScaleUpShift', 'fClutchChangeRateScaleDownShift', 'fDriveBiasFront'] },
  { title: 'Тормоза и руль', fields: ['fBrakeForce', 'fBrakeBiasFront', 'fHandBrakeForce', 'fSteeringLock'] },
  { title: 'Сцепление шин', fields: ['fTractionCurveMax', 'fTractionCurveMin', 'fTractionCurveLateral', 'fTractionBiasFront', 'fLowSpeedTractionLossMult', 'fTractionLossMult'] },
  { title: 'Масса и подвеска', fields: ['fMass', 'fInitialDragCoeff', 'fSuspensionForce', 'fSuspensionCompDamp', 'fSuspensionReboundDamp', 'fSuspensionRaise', 'fSuspensionBiasFront', 'fAntiRollBarForce'] },
  { title: 'Повреждения', fields: ['fCollisionDamageMult', 'fDeformationDamageMult', 'fEngineDamageMult', 'fWeaponDamageMult'] }
]

type Values = Record<string, number>

/** Пресеты: что меняем относительно заводских значений */
const PRESETS: { id: string; label: string; hint: string; apply(v: Values): Values }[] = [
  {
    id: 'sport', label: 'Спорт', hint: 'Быстрее разгон и тормоза, цепче, жёстче подвеска',
    apply: (v) => ({ ...v, fInitialDriveForce: v.fInitialDriveForce * 1.15, fInitialDriveMaxFlatVel: v.fInitialDriveMaxFlatVel * 1.06, fBrakeForce: v.fBrakeForce * 1.15, fTractionCurveMax: v.fTractionCurveMax * 1.08, fTractionCurveMin: v.fTractionCurveMin * 1.08, fSuspensionForce: v.fSuspensionForce * 1.1, fAntiRollBarForce: v.fAntiRollBarForce * 1.2, fSuspensionRaise: v.fSuspensionRaise - 0.02 })
  },
  {
    id: 'drift', label: 'Дрифт', hint: 'Задний привод, меньше сцепления, больше угол руля',
    apply: (v) => ({ ...v, fDriveBiasFront: 0, fTractionCurveMax: v.fTractionCurveMax * 0.82, fTractionCurveMin: v.fTractionCurveMin * 0.75, fTractionCurveLateral: v.fTractionCurveLateral * 1.25, fSteeringLock: Math.min(70, Math.max(v.fSteeringLock, 55)), fLowSpeedTractionLossMult: v.fLowSpeedTractionLossMult * 1.3, fInitialDriveForce: v.fInitialDriveForce * 1.1 })
  },
  {
    id: 'real', label: 'Реалистично', hint: 'Чуть тяжелее, меньше сцепления, сильнее мнётся',
    apply: (v) => ({ ...v, fMass: v.fMass * 1.05, fTractionCurveMax: v.fTractionCurveMax * 0.95, fTractionCurveMin: v.fTractionCurveMin * 0.95, fBrakeForce: v.fBrakeForce * 0.92, fDeformationDamageMult: v.fDeformationDamageMult * 1.2 })
  },
  {
    id: 'arcade', label: 'Аркада', hint: 'Очень цепкая, быстрая, почти не ломается',
    apply: (v) => ({ ...v, fTractionCurveMax: v.fTractionCurveMax * 1.2, fTractionCurveMin: v.fTractionCurveMin * 1.2, fBrakeForce: v.fBrakeForce * 1.3, fInitialDriveForce: v.fInitialDriveForce * 1.2, fAntiRollBarForce: v.fAntiRollBarForce * 1.4, fCollisionDamageMult: v.fCollisionDamageMult * 0.6, fDeformationDamageMult: v.fDeformationDamageMult * 0.6 })
  }
]

const fmt = (v: number | undefined, step: number): string =>
  v == null ? '—' : step >= 1 ? String(Math.round(v)) : v.toFixed(step < 0.01 ? 3 : 2)

export function HandlingEditor({ vehicle, onClose }: { vehicle: VehicleItem; onClose(): void }) {
  const toast = useApp((s) => s.toast)
  const upsertJob = useApp((s) => s.upsertJob)
  const vehicles = useApp((s) => s.catalog?.vehicles ?? [])
  const [orig, setOrig] = useState<Values | null>(null)
  const [vals, setVals] = useState<Values>({})
  const [name, setName] = useState('')
  const [cmpId, setCmpId] = useState('')
  const [cmp, setCmp] = useState<Values | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    window.clothStudio.engine
      .getHandling(vehicle.id)
      .then((h) => {
        const v = Object.fromEntries(h.fields.map((f) => [f.name, f.value]))
        setOrig(v)
        setVals(v)
        setName(h.handlingName)
      })
      .catch((e) => setErr(cleanError(e)))
  }, [vehicle.id])

  useEffect(() => {
    if (!cmpId) return setCmp(null)
    window.clothStudio.engine
      .getHandling(cmpId)
      .then((h) => setCmp(Object.fromEntries(h.fields.map((f) => [f.name, f.value]))))
      .catch((e) => toast(cleanError(e), 'error'))
  }, [cmpId, toast])

  const changed = useMemo(() => (orig ? Object.keys(vals).filter((k) => Math.abs((vals[k] ?? 0) - (orig[k] ?? 0)) > 1e-6) : []), [vals, orig])

  const clamp = (k: string, v: number): number => {
    const m = FIELDS[k]
    return m ? Math.min(m.max, Math.max(m.min, v)) : v
  }

  const save = async (): Promise<void> => {
    if (!orig || changed.length === 0) return
    setSaving(true)
    try {
      const values = Object.fromEntries(changed.map((k) => [k, vals[k]]))
      const job = await window.clothStudio.engine.buildHandling(vehicle.id, values)
      upsertJob(job)
      toast(`Сохраняю управляемость (${changed.length} изм.) — готовый пак в «Выгрузках»`, 'success')
      onClose()
    } catch (e) {
      toast(cleanError(e), 'error')
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="flex max-h-[94vh] w-[860px] max-w-[96vw] flex-col rounded-xl border border-line bg-[#121215] shadow-2xl">
        <div className="flex items-center justify-between border-b border-line px-5 py-3">
          <div>
            <div className="flex items-center gap-2 text-[14px] font-semibold text-white">
              <Gauge size={16} className="text-accent" /> Управляемость · {vehicle.title}
            </div>
            <div className="text-[11.5px] text-muted">
              {vehicle.spawnName} · handling «{name || '…'}» · изменено: {changed.length}
            </div>
          </div>
          <button className="btn-ghost h-8 w-8 p-0" onClick={onClose} title="Закрыть">
            <X size={16} />
          </button>
        </div>

        {err ? (
          <div className="p-6 text-[12.5px] text-red-300">{err}</div>
        ) : !orig ? (
          <div className="flex items-center gap-2 p-6 text-[12px] text-muted">
            <Loader2 size={14} className="animate-spin" /> Читаю handling.meta…
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-2.5">
              <span className="text-[11px] text-muted">Пресеты:</span>
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  title={p.hint}
                  className="rounded-md border border-line bg-base px-2.5 py-1 text-[11.5px] text-zinc-200 hover:border-accent hover:text-white"
                  onClick={() => {
                    const next = p.apply(orig)
                    setVals(Object.fromEntries(Object.entries(next).map(([k, v]) => [k, clamp(k, v)])))
                  }}
                >
                  {p.label}
                </button>
              ))}
              <button className="btn-ghost ml-1 h-7 px-2 text-[11px]" onClick={() => setVals(orig)} title="Вернуть заводские значения">
                <RotateCcw size={12} /> Заводские
              </button>
              <div className="ml-auto flex items-center gap-2 text-[11px] text-muted">
                Сравнить с
                <select value={cmpId} onChange={(e) => setCmpId(e.target.value)} className="h-7 rounded border border-line bg-base px-1.5 text-[11.5px] text-zinc-200">
                  <option value="">—</option>
                  {vehicles.filter((v) => v.id !== vehicle.id).map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.title} ({v.spawnName})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid min-h-0 flex-1 grid-cols-2 gap-x-6 gap-y-4 overflow-y-auto px-5 py-4">
              {GROUPS.map((g) => {
                const present = g.fields.filter((f) => vals[f] != null)
                if (present.length === 0) return null
                return (
                  <div key={g.title}>
                    <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-white">{g.title}</div>
                    <div className="space-y-2">
                      {present.map((f) => {
                        const m = FIELDS[f]
                        const v = vals[f]
                        const o = orig[f]
                        const diff = Math.abs(v - o) > 1e-6
                        return (
                          <div key={f} title={`${m.hint} · ${f}`}>
                            <div className="flex items-baseline justify-between text-[11px]">
                              <span className={clsx(diff ? 'text-white' : 'text-muted')}>{m.label}</span>
                              <span className="font-mono text-zinc-300">
                                {fmt(v, m.step)}
                                {diff && <span className="text-dim"> (было {fmt(o, m.step)})</span>}
                                {cmp && cmp[f] != null && <span className="text-accent"> · {fmt(cmp[f], m.step)}</span>}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={m.min}
                              max={m.max}
                              step={m.step}
                              value={v}
                              onChange={(e) => setVals({ ...vals, [f]: Number(e.target.value) })}
                              className="h-1 w-full accent-[#2563eb]"
                            />
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>

            <div className="flex items-center gap-3 border-t border-line px-5 py-3">
              <p className="flex-1 text-[10.5px] leading-snug text-dim">
                Сохранится копия dlc.rpf машины, в которой изменён только handling.meta. Замени ей пак на сервере.
                {cmp && ' Синим — значения машины для сравнения.'} Если handling общий для нескольких машин пака, изменения применятся ко всем.
              </p>
              <button className="btn-primary h-10 px-5 text-[12.5px]" onClick={save} disabled={saving || changed.length === 0}>
                {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Сохранить в пак
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
