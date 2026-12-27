import { useSyncExternalStore } from 'react'
import { Clapperboard, CodeXml, Frame, PenLine, Pencil } from 'lucide-react'
import { PendingEditContext } from './pending-edit-context'
import { NumberField } from './fields'
import { ColorSwatchPicker } from './ColorInput'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'

type ToolbeltMode = 'draw' | 'design' | 'motion' | 'dev'
export function FigmaToolbeltMode({ mode, disabled, onChange }: {
  mode: ToolbeltMode; disabled: boolean; onChange: (mode: ToolbeltMode) => boolean
}) {
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'
  const modes = [
    ['design', en ? 'Design' : '设计', Frame],
    ['draw', en ? 'Draw' : '绘制', PenLine],
    ['motion', en ? 'Motion' : '动效', Clapperboard],
    ['dev', en ? 'Dev Mode' : '开发模式', CodeXml],
  ] as const
  return <div className="figma-toolbelt-mode" role="radiogroup" aria-label={en ? 'Toolbelt Mode' : '工具带模式'}
    onKeyDown={event => {
      if (
        disabled ||
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 ||
        !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)
      ) return
      event.preventDefault()
      event.stopPropagation()
      const step = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1
      const index = modes.findIndex(([value]) => mode === value)
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? modes.length - 1 : (index + step + modes.length) % modes.length
      if (onChange(modes[next][0])) event.currentTarget.querySelectorAll('button')[next]?.focus()
    }}>
    {modes.map(([value, label, Icon]) => (
      <button type="button" key={value} role="radio" aria-checked={mode === value} aria-label={label}
        data-testid={value === 'dev' ? 'dev-mode-toggle' : undefined}
        aria-keyshortcuts={value === 'dev' ? 'Shift+D' : value === 'draw' ? 'Alt+Shift+D' : undefined}
        data-tooltip={value === 'dev' ? label + ' (Shift+D)' : value === 'draw' ? label + ' (Alt+Shift+D)' : label}
        disabled={disabled} tabIndex={mode === value ? 0 : -1} onClick={() => {
          if (disabled) return
          onChange((value === 'motion' || value === 'dev') && mode === value ? 'design' : value)
        }}>
        <Icon size={16} aria-hidden="true" />
      </button>
    ))}
  </div>
}

export function DrawPencilToolbar({ editor }: { editor: Editor }) {
  const { locale } = useInterfacePreferences()
  const label = (zh: string, en: string) => locale === 'en' ? en : zh
  const readOnly = useEditorReadOnly(editor)
  const pencil = useSyncExternalStore(editor.subscribe, () => editor.state.pencil)
  const blocked = readOnly || editor.readOnly
  const safeWidth = Number.isFinite(pencil.width) ? Math.max(0.5, Math.min(200, pencil.width)) : 3
  const updateWidth = (width: number) => {
    if (blocked || editor.readOnly || !Number.isFinite(width)) return
    editor.set({ pencil: { ...editor.state.pencil, width: Math.max(0.5, Math.min(200, width)) } })
  }
  return <div className="draw-pencil-tools" role="group" aria-label={label('铅笔工具栏', 'Pencil toolbar')}>
    <Pencil size={16} aria-hidden="true" />
    <label className="draw-pencil-color" title={label('描边颜色', 'Stroke color')}>
      <ColorSwatchPicker
        label={label('描边颜色', 'Stroke color')}
        disabled={blocked}
        value={/^#[0-9a-f]{6}$/i.test(pencil.color) ? pencil.color : '#000000'}
        onChange={color => {
          if (blocked || editor.readOnly) return
          editor.set({ pencil: { ...editor.state.pencil, color } })
        }}
      />
    </label>
    <PendingEditContext.Provider value={null}>
      <NumberField label={label('描边粗细', 'Stroke weight')} value={safeWidth} unit="number"
        min={0.5} max={200} step={0.25} disabled={blocked} onChange={updateWidth} />
    </PendingEditContext.Provider>
    <input type="range" min={0.5} max={200} step={0.25} value={safeWidth} disabled={blocked}
      aria-label={label('描边粗细滑块', 'Stroke weight slider')} onChange={event => updateWidth(event.target.valueAsNumber)} />
  </div>
}
