import { useCallback } from 'react'
import { useApp } from '../store/useApp'

/** Запуск сборки DLC и переход в «Выгрузки». */
export function useBuildDlc(): () => Promise<void> {
  return useCallback(async () => {
    const { selected, packName, toast, setView, upsertJob, optimize } = useApp.getState()
    if (selected.length === 0) {
      toast('Сначала выберите вещи в каталоге', 'error')
      return
    }
    try {
      const job = await window.clothStudio.engine.buildDlc({ packName, itemIds: selected, optimizeTextures: optimize, maxTextureSize: 2048 })
      upsertJob(job)
      setView('exports')
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }, [])
}

/** Убираем префикс «Error invoking remote method ...: Error: » из ошибок IPC */
export function cleanError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
