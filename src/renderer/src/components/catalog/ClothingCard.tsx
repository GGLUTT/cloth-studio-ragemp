import { memo, useState } from 'react'
import clsx from 'clsx'
import type { ClothingItem } from '@shared/types'
import { countLabel } from '../../lib/format'
import { Checkbox } from '../ui/Checkbox'
import { PreviewImage } from './PreviewImage'
import { TextureSelect } from './TextureSelect'

interface Props {
  item: ClothingItem
  selected: boolean
  textureIndex: number
  dense: boolean
  onToggle(id: string): void
  onTexture(id: string, index: number): void
  onOpen3d(id: string): void
}

const TEX_FORMS: [string, string, string] = ['текстура', 'текстуры', 'текстур']

export const ClothingCard = memo(function ClothingCard({
  item, selected, textureIndex, dense, onToggle, onTexture, onOpen3d
}: Props) {
  const [ready, setReady] = useState(item.hasPreview)
  const texUrl = item.textures[textureIndex]?.previewUrl ?? (textureIndex === 0 ? item.previewUrl : undefined)

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onToggle(item.id)}
      onKeyDown={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          onToggle(item.id)
        }
      }}
      className={clsx(
        'group relative flex cursor-pointer flex-col rounded-xl border p-3 outline-none transition-[border-color,box-shadow,background]',
        'focus-visible:ring-2 focus-visible:ring-accent/60',
        selected
          ? 'border-accent/80 bg-[linear-gradient(to_top,rgba(37,99,235,0.30),rgba(37,99,235,0.04)_55%,#141417)] shadow-glow'
          : 'border-line bg-card hover:border-zinc-700 hover:bg-[linear-gradient(to_top,rgba(37,99,235,0.12),#141417_60%)]'
      )}
    >
      {/* верхняя строка */}
      <div className="relative z-10 flex items-center justify-between">
        {ready ? (
          <span className="rounded bg-black/50 px-1.5 py-[3px] text-[9.5px] font-semibold tracking-wide text-zinc-200">
            3D-ПРЕВЬЮ
          </span>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onOpen3d(item.id)
            }}
            className="h-6 rounded-md bg-black/50 px-2 text-[10px] font-semibold text-zinc-200 hover:bg-white/10 hover:text-white"
            title="Открыть 3D-просмотр"
          >
            3D
          </button>
          <Checkbox checked={selected} onChange={() => onToggle(item.id)} title={selected ? 'Убрать из пака' : 'Добавить в пак'} />
        </div>
      </div>

      {/* превью */}
      <div className={clsx('relative -mt-4 flex items-center justify-center', dense ? 'h-[130px]' : 'h-[190px]')}>
        <PreviewImage
          itemId={item.id}
          textureIndex={textureIndex}
          url={texUrl}
          alt={item.title}
          onReady={() => setReady(true)}
        />
      </div>

      {/* инфо */}
      <div className="mt-2 min-w-0">
        <div className="truncate text-[13px] font-semibold text-white" title={item.title}>
          {item.title}
        </div>
        <div className="mt-1 truncate font-mono text-[11px] text-muted">{item.modelFile}</div>
        <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px]">
          <span className="truncate text-zinc-400" title={item.sourcePack}>
            {item.sourcePack}
          </span>
          <span className="shrink-0 font-medium text-zinc-200">{countLabel(item.textures.length, TEX_FORMS)}</span>
        </div>
      </div>

      <div className="mt-2.5" onClick={(e) => e.stopPropagation()}>
        <TextureSelect textures={item.textures} value={textureIndex} onChange={(i) => onTexture(item.id, i)} />
      </div>
    </div>
  )
})
