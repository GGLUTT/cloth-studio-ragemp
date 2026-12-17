import { useEffect, useState } from 'react'
import { FolderOpen, RefreshCw, Settings, X } from 'lucide-react'
import { rescanCatalog } from '../hooks/useCatalogActions'
import type { AppSettings } from '@shared/types'
import { PageHeader } from '../components/shell/PageHeader'
import { useApp } from '../store/useApp'

export function SettingsPage() {
  const engine = useApp((s) => s.engine)
  const [cfg, setCfg] = useState<AppSettings | null>(null)

  useEffect(() => {
    window.clothStudio.settings.get().then(setCfg)
  }, [])

  const patch = async (p: Partial<AppSettings>): Promise<void> => setCfg(await window.clothStudio.settings.set(p))
  const pick = async (key: 'workspaceDir' | 'gtaDir', title: string): Promise<void> => {
    const dir = await window.clothStudio.files.pickFolder(title)
    if (!dir) return
    await patch({ [key]: dir })
    if (key === 'gtaDir') useApp.setState({ engine: await window.clothStudio.engine.info() })
    await rescanCatalog()
  }

  if (!cfg) return null

  return (
    <div className="h-full overflow-y-auto px-8 pb-10">
      <PageHeader icon={<Settings size={18} />} title="Настройки" subtitle="Рабочая папка, путь к игре и подключённые DLC." />

      <div className="mt-6 max-w-3xl space-y-4">
        <PathRow
          label="Рабочая папка"
          hint="Сюда сохраняются превью, кэш каталога и собранные паки (selected_clothing/…)."
          value={cfg.workspaceDir}
          onPick={() => pick('workspaceDir', 'Рабочая папка Cloth Studio')}
        />
        <PathRow
          label="Папка GTA V"
          hint={
            'Нужна движку для ключей шифрования NG-архивов (паки самой игры). Моды и серверные паки (OPEN) читаются и без неё. ' +
            (engine?.keysLoaded ? 'Ключи загружены ✓' : engine?.keysError ? `Ключи: ${engine.keysError}` : '')
          }
          value={cfg.gtaDir || 'Не найдена'}
          onPick={() => pick('gtaDir', 'Папка с GTA5.exe')}
        />

        <div className="card-surface p-5">
          <div className="flex items-center justify-between">
            <div className="text-[13px] font-semibold text-white">Подключённые DLC</div>
            <button className="btn-ghost h-8 text-[12px]" onClick={rescanCatalog}>
              <RefreshCw size={14} /> Пересканировать
            </button>
          </div>
          <div className="mt-1 text-[12px] text-muted">Добавляются кнопкой «Подключить DLC» в каталоге.</div>
          <div className="mt-3 space-y-1.5">
            {cfg.dlcDirs.length === 0 && <div className="text-[12px] text-dim">Пока ничего не подключено</div>}
            {cfg.dlcDirs.map((d) => (
              <div key={d} className="flex items-center gap-2 rounded-md bg-elevated px-3 py-2 font-mono text-[11.5px] text-zinc-300">
                <span className="flex-1 truncate">{d}</span>
                <button
                  onClick={async () => {
                    await patch({ dlcDirs: cfg.dlcDirs.filter((x) => x !== d) })
                    await rescanCatalog()
                  }}
                  className="text-muted hover:text-white"
                  title="Отключить"
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="card-surface p-5 text-[12px] text-muted">
          Движок: <span className="text-zinc-200">{engine?.mode === 'native' ? 'ClothStudio.Engine (.NET)' : 'демо-заглушка'}</span>
          {' · '}версия <span className="text-zinc-200">{engine?.version}</span>
        </div>
      </div>
    </div>
  )
}

function PathRow({ label, hint, value, onPick }: { label: string; hint: string; value: string; onPick(): void }) {
  return (
    <div className="card-surface flex items-center gap-4 p-5">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-semibold text-white">{label}</div>
        <div className="mt-1 text-[12px] text-muted">{hint}</div>
        <div className="mt-2 truncate font-mono text-[11.5px] text-zinc-300">{value}</div>
      </div>
      <button className="btn-ghost shrink-0" onClick={onPick}>
        <FolderOpen size={16} /> Изменить
      </button>
    </div>
  )
}
