import type { Editor } from './engine'
import { defaultSizing, type DesignNode, type Sizing } from './model'
import { usePropertyText } from './property-interface-messages'
import { commonValue } from './selection-properties'
import { applyWholeTextStyle } from './text'
import { MenuSelect, type MenuSelectOption } from './MenuSelect'

export function TextSizingControls({ editor, nodes, sketch = false }: {
  editor: Editor
  nodes: DesignNode[]
  sketch?: boolean
}) {
  const { tr } = usePropertyText()
  const setSizing = (patch: Partial<Sizing> | ((current: Sizing) => Partial<Sizing>)) => editor.updateProperties(nodes.map(node => node.id), node => {
    const current = { ...defaultSizing(), ...node.sizing }
    const next = typeof patch === 'function' ? patch(current) : patch
    node.sizing = { ...current, ...next }
    applyWholeTextStyle(node, { wrap: node.sizing.width !== 'hug' })
  }, '调整文字尺寸模式')
  if (sketch) {
    const { doc } = editor.state, parents = editor.parentMap()
    const allowFill = nodes.every(node => {
      const container = doc.nodes[parents.get(node.id) || '']
      return !!container?.layout && container.layout.mode !== 'none' && !node.sizing?.absolute
    })
    return <div className="text-sizing-axes">
      {(['width', 'height'] as const).map(axis => {
        const mode = commonValue(nodes.map(node => node.sizing?.[axis] ?? 'fixed'))
        const label = tr(axis === 'width' ? '宽度模式' : '高度模式')
        const options: MenuSelectOption[] = [
          ...(mode === undefined ? [{ value: '', label: tr('混合'), disabled: true }] : []),
          { value: 'fixed', label: tr('固定') },
          { value: 'hug', label: tr('适应') },
          ...((allowFill || mode === 'fill') ? [{ value: 'fill', label: tr('填满'), disabled: !allowFill }] : []),
        ]
        return <label key={axis}><span>{tr(axis === 'width' ? '宽度' : '高度')}</span>
          <MenuSelect label={label} value={mode ?? ''} options={options}
            onChange={value => setSizing({ [axis]: value as Sizing['width'] })} />
        </label>
      })}
    </div>
  }
  const mode = commonValue(nodes.map(node =>
    node.sizing?.width === 'hug' && node.sizing?.height === 'hug' ? 'width'
      : node.sizing?.height === 'hug' ? 'height' : 'fixed'))
  const options: MenuSelectOption[] = [
    ...(mode === undefined ? [{ value: '', label: tr('混合'), disabled: true }] : []),
    { value: 'width', label: tr('自动宽度') },
    { value: 'height', label: tr('自动高度') },
    { value: 'fixed', label: tr('固定尺寸') },
  ]
  return <label className="labeled-select figma-text-sizing-field"><span>{tr('文字尺寸')}</span>
    <MenuSelect label={tr('文字尺寸模式')} value={mode ?? ''} options={options} onChange={next => {
      setSizing(current => next === 'width'
        ? { width: 'hug', height: 'hug' }
        : next === 'height'
          ? { width: current.width === 'hug' ? 'fixed' : current.width, height: 'hug' }
          : { width: 'fixed', height: 'fixed' })
    }} />
  </label>
}
