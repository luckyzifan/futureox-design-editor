import { Lasso, Scissors, Spline, X } from 'lucide-react'
import { toolGlyph, type GlyphIcon } from './chrome-icons'
import type { Tool } from './engine'
import type { InterfaceLocale } from './interface-preference'
import './figma-vector-edit.css'

const copy = {
  'zh-CN': { move: '移动', lasso: '套索', pen: '钢笔', bend: '弯折', bucket: '油漆桶', cut: '剪刀', eraser: '橡皮擦', done: '完成' },
  en: { move: 'Move', lasso: 'Lasso', pen: 'Pen', bend: 'Bend', bucket: 'Paint bucket', cut: 'Cut', eraser: 'Erase', done: 'Done' },
} as const

/** Figma vector-edit floating secondary toolbar: Move, Lasso, Pen, Paint, Bend, Cut, Erase, and Done. */
export function FigmaVectorEditToolbar({ tool, locale, disabled, onTool, onDone }: {
  tool: Tool
  locale: InterfaceLocale
  disabled: boolean
  onTool: (tool: Tool) => void
  onDone: () => void
}) {
  const text = copy[locale]
  const item = (id: Tool, label: string, icon: GlyphIcon) => {
    const Icon = icon
    return <button type="button" aria-label={label} aria-pressed={tool === id} className={tool === id ? 'active' : undefined}
      disabled={disabled} data-tool={id} data-testid={`vector-edit-${id}`} onClick={() => onTool(id)}>
      <Icon size={15} aria-hidden="true" /><span>{label}</span>
    </button>
  }
  return <div className="tool-group vector-edit-toolbar" data-testid="vector-edit-toolbar" data-ui-mode="figma" role="group" aria-label={text.done}>
    {item('vector', text.move, toolGlyph.select)}
    {item('vector-lasso', text.lasso, Lasso)}
    {item('pen', text.pen, toolGlyph.pen)}
    {item('paint-bucket', text.bucket, toolGlyph['paint-bucket'])}
    {item('bend', text.bend, Spline)}
    {item('cut', text.cut, Scissors)}
    {item('eraser', text.eraser, toolGlyph.eraser)}
    <button type="button" className="vector-edit-done" data-tool="done" data-testid="vector-edit-done" aria-label={text.done} disabled={disabled}
      onClick={onDone}><X size={14} aria-hidden="true" /><span>{text.done}</span></button>
  </div>
}
