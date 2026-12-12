import { Spline } from 'lucide-react'
import { toolGlyph } from './chrome-icons'
import type { Tool } from './engine'
import type { InterfaceLocale } from './interface-preference'

const copy = {
  'zh-CN': { move: '移动', pen: '钢笔', bend: '弯折', bucket: '油漆桶', done: '完成' },
  en: { move: 'Move', pen: 'Pen', bend: 'Bend', bucket: 'Paint bucket', done: 'Done' },
} as const

/** Figma vector-edit toolbelt: move, pen, bend, paint bucket, and Done. */
export function FigmaVectorEditToolbar({ tool, locale, disabled, onTool, onDone }: {
  tool: Tool
  locale: InterfaceLocale
  disabled: boolean
  onTool: (tool: Tool) => void
  onDone: () => void
}) {
  const text = copy[locale]
  const item = (id: Tool, label: string, icon: typeof toolGlyph.select) => {
    const Icon = icon
    return <button type="button" aria-label={label} aria-pressed={tool === id} disabled={disabled}
      data-testid={`vector-edit-${id}`} onClick={() => onTool(id)}>
      <Icon size={16} aria-hidden="true" /><span>{label}</span>
    </button>
  }
  return <div className="tool-group vector-edit-toolbar" data-testid="vector-edit-toolbar" role="group" aria-label={text.done}>
    {item('vector', text.move, toolGlyph.select)}
    {item('pen', text.pen, toolGlyph.pen)}
    <button type="button" aria-label={text.bend} aria-pressed={tool === 'bend'} disabled={disabled}
      data-testid="vector-edit-bend" onClick={() => onTool('bend')}>
      <Spline size={16} aria-hidden="true" /><span>{text.bend}</span>
    </button>
    {item('paint-bucket', text.bucket, toolGlyph['paint-bucket'])}
    <button type="button" className="vector-edit-done" data-testid="vector-edit-done" aria-label={text.done} disabled={disabled}
      onClick={onDone}>{text.done}</button>
  </div>
}
