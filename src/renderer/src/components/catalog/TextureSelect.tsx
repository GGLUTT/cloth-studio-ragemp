import type { TextureVariant } from '@shared/types'
import { pad2, stripExt } from '../../lib/format'
import { Select } from '../ui/Select'

/** Дропдаун расцветки прямо в карточке: «01 / 15 · jbib_diff_139_a_uni» */
export function TextureSelect({
  textures, value, onChange
}: { textures: TextureVariant[]; value: number; onChange(i: number): void }) {
  const total = pad2(textures.length)
  const name = (f: string): string => (f.startsWith('custom:') ? 'своя расцветка (из фото)' : stripExt(f))
  const cur = textures[value] ?? textures[0]
  return (
    <Select
      size="sm"
      value={value}
      onChange={onChange}
      maxHeight={240}
      className="bg-black/35 font-medium"
      display={
        <span>
          <span className="text-white">{pad2(value + 1)} / {total}</span>
          <span className="text-muted"> · </span>
          <span className="font-mono text-zinc-300">{cur ? name(cur.file) : '—'}</span>
        </span>
      }
      options={textures.map((t) => ({
        value: t.index,
        label: <span className="font-mono">{name(t.file)}</span>,
        hint: `${pad2(t.index + 1)} / ${total}`
      }))}
    />
  )
}
