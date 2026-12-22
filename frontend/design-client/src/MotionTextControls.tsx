import { useState } from 'react'
import { utf8ByteLength } from './shared/encoding'
import type { AnimationClip, Easing } from './animation'
import { emptySystem } from './design-system'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { uid } from './model'
import { MOTION_TRACKS_SCHEMA, setTextAnimation, type TextMotionEffect } from './motion-tracks'
import { cloneValue } from './draft'

export function MotionTextControls({ editor, clip, nodeId, easing }: {
  editor: Editor; clip: AnimationClip; nodeId: string; easing: Easing
}) {
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'
  const [editIndex, setEditIndex] = useState<number>()
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [effect, setEffect] = useState<TextMotionEffect>({
    property: 'opacity', unit: 'character', amount: 0, durationMs: Math.min(280, clip.durationMs),
    staggerMs: 45, reverse: false, exit: false, easing,
  })
  const { doc } = editor.state
  if (doc.nodes[nodeId]?.kind !== 'text') return null
  const effects = clip.motion?.textAnimations?.find(track => track.nodeId === nodeId)?.effects ?? []
  const styles = Object.entries(doc.designSystem?.motionTextStyles ?? {})
  const validName = !!name.trim() && utf8ByteLength(name.trim()) <= 200
  const props = { opacity: en ? 'Opacity' : '不透明度', x: en ? 'Horizontal offset' : '水平位移', y: en ? 'Vertical offset' : '垂直位移' }
  const units = { character: en ? 'Character' : '字符', word: en ? 'Word' : '词', line: en ? 'Line' : '行', paragraph: en ? 'Paragraph' : '段落' }
  const edit = (next: TextMotionEffect[]) => {
    const result = editor.change(en ? 'Edit text animation' : '编辑文字动画', draft => {
      const active = draft.animations?.find(item => item.id === clip.id)
      if (!active || active.pageId !== editor.state.page) throw Error('Motion clip changed')
      setTextAnimation(draft, active, nodeId, next)
    })
    if (result.status === 'rejected') {
      setError(en ? 'Text animation parameters are out of range.' : '文字动画参数超出有效范围。')
      return
    }
    setError('')
    setEditIndex(undefined)
  }
  const save = () => {
    const styleName = name.trim()
    if (!validName || !effects.length) return
    editor.change(en ? 'Save text animation style' : '保存文字动画样式', draft => {
      const system = draft.designSystem ??= emptySystem()
      const catalog = system.motionTextStyles ??= {}
      const id = Object.keys(catalog).find(id => catalog[id].name === styleName) ?? uid()
      catalog[id] = { name: styleName, effects: cloneValue(effects) }
      if (draft.schemaVersion < MOTION_TRACKS_SCHEMA) draft.schemaVersion = MOTION_TRACKS_SCHEMA
    })
  }
  const numeric = (field: 'amount' | 'durationMs' | 'staggerMs', label: string, min: number, max: number) =>
    <label key={field}>{label} <input name={`motion-text-${field}`} type="number" value={effect[field]} min={min} max={max} step="any"
      onChange={event => {
        const value = event.target.valueAsNumber
        if (Number.isFinite(value)) setEffect(previous => ({ ...previous, [field]: value }))
      }} /></label>
  return <fieldset className="motion-extension" data-testid="motion-text-animation">
    <legend>{en ? 'Text animation' : '文字动画'}</legend>
    <label>{en ? 'Property' : '属性'} <select name="motion-text-property" value={effect.property} onChange={event => {
      const property = event.target.value as TextMotionEffect['property']
      setEffect(previous => ({ ...previous, property, amount: property === 'opacity' ? 0 : 20 }))
    }}>{Object.entries(props).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></label>
    <label>{en ? 'Unit' : '单位'} <select name="motion-text-unit" value={effect.unit}
      onChange={event => {
        const unit = event.target.value as TextMotionEffect['unit']
        setEffect(previous => ({ ...previous, unit }))
      }}>{Object.entries(units).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></label>
    {numeric('amount', en ? 'Amount' : '幅度', effect.property === 'opacity' ? 0 : -4096, effect.property === 'opacity' ? 1 : 4096)}
    {numeric('durationMs', en ? 'Duration (ms)' : '时长 (ms)', 1, 600000)}
    {numeric('staggerMs', en ? 'Stagger (ms)' : '错开 (ms)', 0, 600000)}
    <label><input type="checkbox" checked={effect.reverse} onChange={event => {
      const reverse = event.target.checked
      setEffect(previous => ({ ...previous, reverse }))
    }} />{en ? 'Reverse order' : '反向顺序'}</label>
    <label><input type="checkbox" checked={effect.exit} onChange={event => {
      const exit = event.target.checked
      setEffect(previous => ({ ...previous, exit }))
    }} />{en ? 'Exit' : '退场'}</label>
    <button type="button" disabled={editIndex === undefined && effects.length >= 8} data-testid="motion-text-add-effect"
      onClick={() => {
        const next = [...effects], value = { ...effect, easing: cloneValue(easing) }
        if (editIndex === undefined) next.push(value)
        else next[editIndex] = value
        edit(next)
      }}>{editIndex === undefined ? (en ? 'Add effect' : '添加效果') : (en ? 'Update effect' : '更新效果')}</button>
    {effects.length > 0 && <ol className="motion-text-effects">
      {effects.map((item, i) => <li key={i}>
        <button type="button" onClick={() => { setEffect(item); setEditIndex(i) }}>{props[item.property]} · {units[item.unit]}</button>
        <button type="button" aria-label={en ? `Remove effect ${i + 1}` : `移除效果 ${i + 1}`}
          onClick={() => edit(effects.filter((_, index) => i !== index))}>×</button>
      </li>)}
    </ol>}
    {styles.length > 0 && <label>{en ? 'Saved styles' : '保存的样式'} <select name="motion-text-styles" value=""
      onChange={event => {
        const style = doc.designSystem?.motionTextStyles?.[event.target.value]
        if (style) edit(style.effects)
      }}><option value="">{en ? 'Apply a style' : '应用样式'}</option>
      {styles.map(([id, style]) => <option key={id} value={id}>{style.name}</option>)}</select></label>}
    <input type="text" aria-label={en ? 'Text animation style name' : '文字动画样式名称'} value={name}
      onChange={event => setName(event.target.value)} />
    <button type="button" disabled={!validName || !effects.length} onClick={save}>{en ? 'Save style' : '保存样式'}</button>
    {error && <p role="alert">{error}</p>}
  </fieldset>
}
