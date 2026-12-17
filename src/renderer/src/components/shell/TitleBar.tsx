import { Minus, Square, X } from 'lucide-react'
import { useApp } from '../../store/useApp'

const APP_VERSION = 'v1.6.0-beta'

/** Перетаскиваемая полоса над контентом + системные кнопки окна. */
export function TitleBar() {
  const engine = useApp((s) => s.engine)
  const w = window.clothStudio.window
  return (
    <div className="drag flex h-8 shrink-0 items-center justify-end gap-1 pl-4">
      {engine?.mode === 'mock' && (
        <span
          className="mr-3 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-px text-[10px] font-medium text-amber-300"
          title="C# движок не найден — используются демо-данные. Соберите: npm run engine:build"
        >
          ДЕМО-ДАННЫЕ
        </span>
      )}
      <span className="mr-3 text-[11px] text-muted">{APP_VERSION}</span>
      <div className="no-drag flex h-full">
        <button onClick={w.minimize} className="grid w-11 place-items-center text-muted hover:bg-white/5 hover:text-white" title="Свернуть">
          <Minus size={15} />
        </button>
        <button onClick={w.toggleMaximize} className="grid w-11 place-items-center text-muted hover:bg-white/5 hover:text-white" title="Развернуть">
          <Square size={12} />
        </button>
        <button onClick={w.close} className="grid w-11 place-items-center text-muted hover:bg-accent hover:text-white" title="Закрыть">
          <X size={16} />
        </button>
      </div>
    </div>
  )
}
