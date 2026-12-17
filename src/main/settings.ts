import { app } from 'electron'
import { join } from 'path'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import type { AppSettings } from '@shared/types'

const file = (): string => join(app.getPath('userData'), 'settings.json')

const defaults = (): AppSettings => ({
  workspaceDir: join(app.getPath('documents'), 'ClothStudio'),
  gtaDir: '',
  dlcDirs: []
})

let cache: AppSettings | null = null

export function getSettings(): AppSettings {
  if (cache) return cache
  try {
    cache = { ...defaults(), ...JSON.parse(readFileSync(file(), 'utf8')) }
  } catch {
    cache = defaults()
  }
  return cache!
}

export function setSettings(patch: Partial<AppSettings>): AppSettings {
  cache = { ...getSettings(), ...patch }
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(file(), JSON.stringify(cache, null, 2), 'utf8')
  return cache
}

/** Поиск папки GTA V (нужна для ключей NG-архивов). */
export function detectGtaDir(): string | null {
  const rel = [
    'GTAV',
    'Grand Theft Auto V',
    'Games/GTAV',
    'Games/Grand Theft Auto V',
    'Program Files/Rockstar Games/Grand Theft Auto V',
    'Program Files/Epic Games/GTAV',
    'Program Files (x86)/Steam/steamapps/common/Grand Theft Auto V',
    'SteamLibrary/steamapps/common/Grand Theft Auto V',
    'Steam/steamapps/common/Grand Theft Auto V',
    'Epic Games/GTAV'
  ]
  for (const letter of 'CDEFGHIJK') {
    for (const r of rel) {
      const dir = join(`${letter}:/`, r)
      if (existsSync(join(dir, 'GTA5.exe'))) return dir
    }
  }
  return null
}
