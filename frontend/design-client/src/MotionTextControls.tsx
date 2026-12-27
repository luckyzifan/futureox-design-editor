import { isPlainKey } from './modal-keyboard'
import { changeMotion, motionReadOnly } from './motion-editing'
import { useEffect, useRef, useState } from 'react'
import { AppSelect } from './AppSelect'
import { utf8ByteLength } from './shared/encoding'
import type { AnimationClip, Easing } from './animation'
import { emptySystem } from './design-system'
import type { Editor } from './engine'
import { useEditorReadOnly } from './editor-selectors'
import { useInterfacePreferences } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { uid } from './model'
import { MOTION_TRACKS_SCHEMA, setTextAnimation, type TextMotionEffect } from './motion-tracks'
import { cloneValue } from './draft'

const EMPTY_EFFECTS: TextMotionEffect[] = []

/** Number field with a local draft so empty, `-` or partially typed values are
 * preserved; valid in-range values commit live, blur/Enter clamp and commit,
 * and invalid drafts revert to the last committed value. */
function MotionNumberInput({ name, label, value, min, max, onCommit }: {
  name: string
  label: string
  value: number
  min: number
  max: number
  onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState(String(value))
  const committed = useRef(value)
  const cancelling = useRef(false)
  useEffect(() => {
    if (committed.current === value) return
    committed.current = value
    setDraft(String(value))
  }, [value])
  const commit = (raw: string) => {
    const trimmed = raw.trim()
    const parsed = trimmed === '' ? NaN : Number(trimmed)
    if (!Number.isFinite(parsed)) {
      setDraft(String(committed.current))
      return
    }
    const clamped = Math.max(min, Math.min(max, parsed))
    const changed = clamped !== committed.current
    committed.current = clamped
    setDraft(String(clamped))
    if (changed) onCommit(clamped)
  }
  return <label>{label} <input name={name} type="text" inputMode="decimal" autoComplete="off" spellCheck={false}
    value={draft} onFocus={() => { cancelling.current = false }}
    onChange={event => {
      cancelling.current = false
      const raw = event.currentTarget.value
      setDraft(raw)
      const trimmed = raw.trim()
      if (!trimmed) return
      const parsed = Number(trimmed)
      if (!Number.isFinite(parsed) || parsed < min || parsed > max || parsed === committed.current) return
      committed.current = parsed
      onCommit(parsed)
    }}
    onBlur={event => {
      if (cancelling.current) { cancelling.current = false; return }
      commit(event.currentTarget.value)
    }}
    onKeyDown={event => {
      if (!isPlainKey(event)) return
      if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        commit(event.currentTarget.value)
        event.currentTarget.blur()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancelling.current = true
        setDraft(String(committed.current))
        event.currentTarget.blur()
      }
    }} /></label>
}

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
  const targetRef = useRef({ nodeId, clipId: clip.id })
  const defaultsRef = useRef({ durationMs: clip.durationMs, easing })
  defaultsRef.current = { durationMs: clip.durationMs, easing }
  useEffect(() => {
    if (targetRef.current.nodeId === nodeId && targetRef.current.clipId === clip.id) return
    targetRef.current = { nodeId, clipId: clip.id }
    setEditIndex(undefined)
    setName('')
    setError('')
    setEffect({
      property: 'opacity', unit: 'character', amount: 0,
      durationMs: Math.min(280, defaultsRef.current.durationMs),
      staggerMs: 45, reverse: false, exit: false, easing: defaultsRef.current.easing,
    })
  }, [nodeId, clip.id])
  useEditorReadOnly(editor)
  const { doc } = editor.state
  const effects = clip.motion?.textAnimations?.find(track => track.nodeId === nodeId)?.effects ?? EMPTY_EFFECTS
  const effectsRef = useRef(effects)
  useEffect(() => {
    if (effectsRef.current === effects) return
    effectsRef.current = effects
    setEditIndex(undefined)
  }, [effects])
  if (doc.nodes[nodeId]?.kind !== 'text') return null
  const locked = motionReadOnly(editor, clip.pageId) || isEffectivelyLocked(doc, nodeId, editor.parentMap(doc))
  const editingIndex = editIndex !== undefined && editIndex >= 0 && editIndex < effects.length ? editIndex : undefined
  const styles = Object.entries(doc.designSystem?.motionTextStyles ?? {})
  const validName = !!name.trim() && utf8ByteLength(name.trim()) <= 200
  const props = { opacity: en ? 'Opacity' : '不透明度', x: en ? 'Horizontal offset' : '水平位移', y: en ? 'Vertical offset' : '垂直位移' }
  const units = { character: en ? 'Character' : '字符', word: en ? 'Word' : '词', line: en ? 'Line' : '行', paragraph: en ? 'Paragraph' : '段落' }
  const edit = (next: TextMotionEffect[]) => {
    if (locked) return
    const result = changeMotion(editor, clip.pageId, en ? 'Edit text animation' : '编辑文字动画', draft => {
      const active = draft.animations?.find(item => item.id === clip.id)
      if (!active || active.pageId !== editor.state.page) throw Error('Motion clip changed')
      setTextAnimation(draft, active, nodeId, next)
    })
    if (result.status === 'rejected') {
      setError(en ? 'Text animation parameters are out of range.' : '文字动画参数超出有效范围。')
      setEditIndex(undefined)
      return
    }
    setError('')
    setEditIndex(undefined)
  }
  const save = () => {
    const styleName = name.trim()
    if (locked || !validName || !effects.length) return
    changeMotion(editor, clip.pageId, en ? 'Save text animation style' : '保存文字动画样式', draft => {
      const system = draft.designSystem ??= emptySystem()
      const catalog = system.motionTextStyles ??= {}
      const id = Object.keys(catalog).find(id => catalog[id].name === styleName) ?? uid()
      catalog[id] = { name: styleName, effects: cloneValue(effects) }
      if (draft.schemaVersion < MOTION_TRACKS_SCHEMA) draft.schemaVersion = MOTION_TRACKS_SCHEMA
    })
  }
  const numeric = (field: 'amount' | 'durationMs' | 'staggerMs', label: string, min: number, max: number) =>
    <MotionNumberInput key={field} name={`motion-text-${field}`} label={label} value={effect[field]} min={min} max={max}
      onCommit={value => setEffect(previous => ({ ...previous, [field]: value }))} />
  return <fieldset className="motion-extension" data-testid="motion-text-animation" disabled={locked}>
    <legend>{en ? 'Text animation' : '文字动画'}</legend>
    <label>{en ? 'Property' : '属性'} <AppSelect
      name="motion-text-property"
      ariaLabel={en ? 'Property' : '属性'}
      disabled={locked}
      value={effect.property}
      options={Object.entries(props).map(([id, label]) => ({ value: id, label }))}
      onChange={next => {
        const property = next as TextMotionEffect['property']
        setEffect(previous => ({ ...previous, property, amount: property === 'opacity' ? 0 : 20 }))
      }}
    /></label>
    <label>{en ? 'Unit' : '单位'} <AppSelect
      name="motion-text-unit"
      ariaLabel={en ? 'Unit' : '单位'}
      disabled={locked}
      value={effect.unit}
      options={Object.entries(units).map(([id, label]) => ({ value: id, label }))}
      onChange={next => {
        const unit = next as TextMotionEffect['unit']
        setEffect(previous => ({ ...previous, unit }))
      }}
    /></label>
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
    <button type="button" disabled={locked || (editingIndex === undefined && effects.length >= 8)} data-testid="motion-text-add-effect"
      onClick={() => {
        const next = [...effects], value = { ...effect, easing: cloneValue(editingIndex === undefined ? easing : effect.easing) }
        if (editingIndex === undefined) next.push(value)
        else next[editingIndex] = value
        edit(next)
      }}>{editingIndex === undefined ? (en ? 'Add effect' : '添加效果') : (en ? 'Update effect' : '更新效果')}</button>
    {effects.length > 0 && <ol className="motion-text-effects">
      {effects.map((item, i) => <li key={i}>
        <button type="button" onClick={() => { setEffect(item); setEditIndex(i) }}>{props[item.property]} · {units[item.unit]}</button>
        <button type="button" aria-label={en ? `Remove effect ${i + 1}` : `移除效果 ${i + 1}`}
          onClick={() => edit(effects.filter((_, index) => i !== index))}>×</button>
      </li>)}
    </ol>}
    {styles.length > 0 && <label>{en ? 'Saved styles' : '保存的样式'} <AppSelect
      name="motion-text-styles"
      disabled={locked}
      ariaLabel={en ? 'Saved styles' : '保存的样式'}
      value=""
      options={[
        { value: '', label: en ? 'Apply a style' : '应用样式' },
        ...styles.map(([id, style]) => ({ value: id, label: style.name })),
      ]}
      onChange={id => {
        const style = doc.designSystem?.motionTextStyles?.[id]
        if (style) edit(style.effects)
      }}
    /></label>}
    <input type="text" aria-label={en ? 'Text animation style name' : '文字动画样式名称'} value={name}
      onChange={event => setName(event.target.value)} />
    <button type="button" disabled={locked || !validName || !effects.length} onClick={save}>{en ? 'Save style' : '保存样式'}</button>
    {error && <p role="alert">{error}</p>}
  </fieldset>
}
