import type { ComponentSlot, VehicleClass } from './types'

/** Слоты в порядке отображения в дропдауне. id — индекс компонента в игре. */
export const SLOTS: { slot: ComponentSlot; label: string; gameId: number; prop?: boolean }[] = [
  { slot: 'jbib', label: 'Верх', gameId: 11 },
  { slot: 'accs', label: 'Нижний слой (майки)', gameId: 8 },
  { slot: 'lowr', label: 'Низ', gameId: 4 },
  { slot: 'feet', label: 'Обувь', gameId: 6 },
  { slot: 'uppr', label: 'Торс (руки)', gameId: 3 },
  { slot: 'teef', label: 'Аксессуары', gameId: 7 },
  { slot: 'hand', label: 'Сумки и рюкзаки', gameId: 5 },
  { slot: 'task', label: 'Бронежилеты', gameId: 9 },
  { slot: 'decl', label: 'Нашивки', gameId: 10 },
  { slot: 'berd', label: 'Маски', gameId: 1 },
  { slot: 'hair', label: 'Причёски', gameId: 2 },
  { slot: 'p_head', label: 'Головные уборы', gameId: 0, prop: true },
  { slot: 'p_eyes', label: 'Очки', gameId: 1, prop: true },
  { slot: 'p_ears', label: 'Серьги', gameId: 2, prop: true },
  { slot: 'p_lwrist', label: 'Часы', gameId: 6, prop: true },
  { slot: 'p_rwrist', label: 'Браслеты', gameId: 7, prop: true }
]

export const slotLabel = (slot: ComponentSlot): string =>
  SLOTS.find((s) => s.slot === slot)?.label ?? slot

export const VEHICLE_CLASSES: { id: VehicleClass; label: string }[] = [
  { id: 'sedan', label: 'Седаны' },
  { id: 'sports', label: 'Спорткары' },
  { id: 'super', label: 'Суперкары' },
  { id: 'coupe', label: 'Купе' },
  { id: 'muscle', label: 'Маслкары' },
  { id: 'suv', label: 'Внедорожники SUV' },
  { id: 'offroad', label: 'Бездорожье' },
  { id: 'compact', label: 'Компакты' },
  { id: 'motorcycle', label: 'Мотоциклы' },
  { id: 'commercial', label: 'Грузовики' },
  { id: 'other', label: 'Прочее' }
]

export const vehicleClassLabel = (c: VehicleClass): string =>
  VEHICLE_CLASSES.find((v) => v.id === c)?.label ?? c
