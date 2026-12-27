import { useEffect, useSyncExternalStore, useState } from 'react'
import { AppSelect } from './AppSelect'
import { MenuSelect } from './MenuSelect'
import { cloneValue } from './draft'
import { emptySystem } from './design-system'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { isCompositionKey } from './modal-keyboard'
import { uid, type DesignDocument, type DesignNode } from './model'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { usePropertyText } from './property-interface-messages'
import { editableAsset } from './sketch-assets'
import { captureSharedCorners } from './sketch-shared-corners'
import {
  applySketchLayerStyle,
  bumpStyleEffectsSchema,
  captureLayerStyle,
  copyLayerStyle,
  hasActiveProtectedStyleConsumer,
} from './sketch-layer-style'
import { captureSharedContext, readSharedStyleContext, writeSharedStyleContext } from './sketch-shared-context'
import { readSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'
import { applyAssetTextStyle, type Typography } from './sketch-shared-style'
import { sketchStyleGroup, sketchStyleGroupRank } from './sketch-style-groups'
import { applySketchTextStyle, captureTextStyle, isSketchTextStyleOverridden } from './sketch-text-style'
import { inheritSketchTypography } from './sketch-library-resources'
import { commonValue } from './selection-properties'

type MultiKind = 'layer' | 'text'


function updateLayerStyleFromSource(editor: Editor, styleId: string, sourceId: string) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return false
  const style = doc.designSystem?.styles[styleId]
  if (!style || style.kind !== 'paint' || !editableAsset(doc, 'layer', styleId)) return false
  const initialParents = editor.parentMap(doc)
  const initialScope = createProtectedNodeScope(doc, initialParents)
  if (isEffectivelyLocked(doc, sourceId, initialParents) || protectedNodeReason(doc, sourceId, initialScope) !== null) return false
  if (hasActiveProtectedStyleConsumer(doc, styleId, 'fills', initialScope)) return false
  if (!commitPendingEdits(editor)) return false
  const res = editor.change('更新共享样式', draft => {
    if (isProtectedPage(draft, editor.state.page)) return
    const draftParents = allParents(draft)
    const draftScope = createProtectedNodeScope(draft, draftParents)
    const source = draft.nodes[sourceId]
    const targetStyle = draft.designSystem?.styles[styleId]
    if (!source || isEffectivelyLocked(draft, source.id, draftParents) || protectedNodeReason(draft, source.id, draftScope) !== null ||
        source.instance || source.instanceOrigin || !targetStyle || targetStyle.kind !== 'paint') return
    if (hasActiveProtectedStyleConsumer(draft, styleId, 'fills', draftScope)) return
    const updated = captureLayerStyle(source, targetStyle.name)
    if (!targetStyle.sketchCorners) delete updated.sketchCorners
    else updated.sketchCorners = cloneValue(targetStyle.sketchCorners.enabled
      ? captureSharedCorners(source, targetStyle.sketchCorners) ?? targetStyle.sketchCorners
      : targetStyle.sketchCorners)
    const nextFade = source.sketchFade ? cloneValue(source.sketchFade) : undefined
    Object.assign(targetStyle, updated)
    writeSharedStyleFade(draft, styleId, nextFade)
    writeSharedStyleContext(draft, styleId, captureSharedContext(source))
    bumpStyleEffectsSchema(draft, updated.effects, nextFade)
    for (const node of Object.values(draft.nodes)) {
      if (node.styleRefs?.fills !== styleId) continue
      if (node.sketchLayerStyleOverridden && node.id !== sourceId) continue
      if (protectedNodeReason(draft, node.id, draftScope) !== null) continue
      if (isEffectivelyLocked(draft, node.id, draftParents)) continue
      applySketchLayerStyle(node, styleId, targetStyle, draft)
    }
  })
  return res.status === 'committed' || res.status === 'unchanged'
}

function updateTextStyleFromSource(editor: Editor, styleId: string, sourceId: string) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return false
  const style = doc.designSystem?.styles[styleId]
  if (!style || style.kind !== 'text' || !editableAsset(doc, 'text', styleId)) return false
  const initialParents = editor.parentMap(doc)
  const initialScope = createProtectedNodeScope(doc, initialParents)
  if (isEffectivelyLocked(doc, sourceId, initialParents) || protectedNodeReason(doc, sourceId, initialScope) !== null) return false
  if (hasActiveProtectedStyleConsumer(doc, styleId, 'textStyle', initialScope)) return false
  if (!commitPendingEdits(editor)) return false
  const res = editor.change('更新字符样式', draft => {
    if (isProtectedPage(draft, editor.state.page)) return
    const draftParents = allParents(draft)
    const draftScope = createProtectedNodeScope(draft, draftParents)
    const source = draft.nodes[sourceId]
    const targetStyle = draft.designSystem?.styles[styleId]
    if (!source || source.kind !== 'text' || isEffectivelyLocked(draft, source.id, draftParents) ||
        protectedNodeReason(draft, source.id, draftScope) !== null || source.instance || source.instanceOrigin ||
        !targetStyle || targetStyle.kind !== 'text') return
    if (hasActiveProtectedStyleConsumer(draft, styleId, 'textStyle', draftScope)) return
    const previousValue = cloneValue(targetStyle.value) as Typography
    const next = captureTextStyle(source, targetStyle.name, previousValue)
    Object.assign(targetStyle, next)
    source.styleRefs = { ...source.styleRefs, textStyle: styleId }
    delete source.sketchTextStyleOverridden
    for (const candidate of Object.values(draft.nodes)) {
      if (candidate.kind !== 'text' || candidate.instanceOrigin || candidate.styleRefs?.textStyle !== styleId) continue
      if (candidate.id === source.id || candidate.sketchTextStyleOverridden) continue
      if (protectedNodeReason(draft, candidate.id, draftScope) !== null) continue
      if (isEffectivelyLocked(draft, candidate.id, draftParents)) continue
      inheritSketchTypography(candidate, previousValue, next.value as Typography)
    }
  })
  return res.status === 'committed' || res.status === 'unchanged'
}

function SketchMultiStylePicker({ editor, nodes, kind }: { editor: Editor; nodes: DesignNode[]; kind: MultiKind }) {
  const { locale, tr } = usePropertyText()
  const en = typeof locale === 'string' && locale.toLowerCase().startsWith('en')
  const doc = useSyncExternalStore(editor.subscribe, () => editor.state.doc, () => editor.state.doc)
  const page = useSyncExternalStore(editor.subscribe, () => editor.state.page, () => editor.state.page)
  const busy = useSyncExternalStore(editor.subscribe, () => editor.state.busy, () => editor.state.busy)
  const interactionActive = useSyncExternalStore(editor.subscribe, () => editor.interactionActive, () => editor.interactionActive)
  const readOnly = useEditorReadOnly(editor)
  const styleKind = kind === 'text' ? 'text' : 'paint'
  const styles = Object.entries(doc.designSystem?.styles || {}).filter(([, style]) => style.kind === styleKind)
  const grouped = styles
    .map(([id, style]) => ({ id, style, group: sketchStyleGroup(doc, styleKind, id) }))
    .sort((a, b) => sketchStyleGroupRank(a.group) - sketchStyleGroupRank(b.group) ||
      a.group.localeCompare(b.group) || a.style.name.localeCompare(b.style.name) || a.id.localeCompare(b.id))
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const targets = kind === 'text'
    ? nodes.filter(node => node.kind === 'text' && !isEffectivelyLocked(doc, node.id, parents) && !node.instance && !node.instanceOrigin)
    : nodes.filter(node => node.kind !== 'text' && node.kind !== 'slice' && !isEffectivelyLocked(doc, node.id, parents) && !node.instance && !node.instanceOrigin)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [choosingUpdate, setChoosingUpdate] = useState(false)
  const anyLocked = nodes.some(node => isEffectivelyLocked(doc, node.id, parents))
  const anyProtected = isProtectedPage(doc, page) ||
    nodes.some(node => protectedNodeReason(doc, node.id, protectedScope) !== null)
  const blocked = readOnly || busy || interactionActive || anyLocked || anyProtected
  useEffect(() => {
    if (blocked) {
      setCreating(false)
      setChoosingUpdate(false)
    }
  }, [blocked])
  if (!targets.length) return null
  const values = targets.map(node => kind === 'text' ? node.styleRefs?.textStyle ?? '' : node.styleRefs?.fills ?? '')
  const common = commonValue(values)
  const mixed = common === undefined
  const current = common ?? ''
  const linkedStyle = current ? doc.designSystem?.styles[current] : undefined
  const editable = (id: string) => !!id && !!editableAsset(doc, kind === 'text' ? 'text' : 'layer', id)
  const editableStyles = grouped.filter(({ id }) => editable(id))
  const selectionBlockedInDraft = (draft: DesignDocument, draftParents: ReturnType<typeof allParents>, draftScope: ReturnType<typeof createProtectedNodeScope>) =>
    isProtectedPage(draft, editor.state.page) ||
    nodes.some(node => isEffectivelyLocked(draft, node.id, draftParents) || protectedNodeReason(draft, node.id, draftScope) !== null)
  const canMutate = () => !blocked && commitPendingEdits(editor)
  const detach = (draft: DesignDocument, target: DesignNode) => {
    delete target.sketchLayerStyleOverridden
    delete target.sketchTextStyleOverridden
    if (target.styleRefs) {
      if (kind === 'text') delete target.styleRefs.textStyle
      else delete target.styleRefs.fills
      if (!Object.keys(target.styleRefs).length) delete target.styleRefs
    }
    const meta = draft.designSystem?.sketchContainers?.nodeMetadata as
      | Record<string, { styleRefs?: Record<string, string> }>
      | undefined
    const nodeMeta = meta?.[target.id]
    if (nodeMeta?.styleRefs) delete nodeMeta.styleRefs.sketchSharedStyleID
  }
  const apply = (id: string) => {
    if (!canMutate()) return
    editor.change(id ? (kind === 'text' ? '应用字符样式' : '应用共享样式') : (kind === 'text' ? '解除字符样式' : '解除图层样式'), draft => {
      const style = id ? draft.designSystem?.styles[id] : undefined
      if (id && style?.kind !== styleKind) return
      const draftParents = allParents(draft)
      const draftScope = createProtectedNodeScope(draft, draftParents)
      if (selectionBlockedInDraft(draft, draftParents, draftScope)) return
      for (const node of targets) {
        const target = draft.nodes[node.id]
        if (!target || isEffectivelyLocked(draft, target.id, draftParents) || target.instance || target.instanceOrigin) continue
        if (kind === 'text') {
          if (target.kind !== 'text') continue
          if (id && style && style.kind === 'text') applySketchTextStyle(draft, target, id, style)
          else detach(draft, target)
        } else if (id && style && style.kind === 'paint') applySketchLayerStyle(target, id, style, draft)
        else detach(draft, target)
      }
      if (id && draft.schemaVersion < 4) draft.schemaVersion = 4
    })
  }
  const create = (title: string) => {
    if (!title || !canMutate()) return false
    const first = targets[0]
    if (!first) return false
    const result = editor.change(kind === 'text' ? '保存字符样式' : '保存共享样式', draft => {
      const draftParents = allParents(draft)
      const draftScope = createProtectedNodeScope(draft, draftParents)
      if (selectionBlockedInDraft(draft, draftParents, draftScope)) return
      const sample = draft.nodes[first.id]
      if (!sample || isEffectivelyLocked(draft, sample.id, draftParents) || sample.instance || sample.instanceOrigin) return
      if (kind === 'text') {
        if (sample.kind !== 'text') return
        const system = (draft.designSystem ??= emptySystem())
        const id = uid()
        const captured = captureTextStyle(sample, title)
        system.styles[id] = captured
        for (const node of targets) {
          const target = draft.nodes[node.id]
          if (!target || target.kind !== 'text' || isEffectivelyLocked(draft, target.id, draftParents) || target.instance || target.instanceOrigin) continue
          applySketchTextStyle(draft, target, id, captured)
        }
        if (draft.schemaVersion < 4) draft.schemaVersion = 4
        return
      }
      const system = (draft.designSystem ??= emptySystem())
      const id = uid()
      const previousKey = sample.styleRefs?.fills
      const previous = previousKey ? system.styles[previousKey] : undefined
      if (previous?.kind === 'paint' && !sample.sketchLayerStyleOverridden)
        copyLayerStyle(sample, previous, previousKey ? readSharedStyleFade(draft, previousKey) : undefined, draft, previousKey ? readSharedStyleContext(draft, previousKey) : undefined)
      delete sample.sketchLayerStyleOverridden
      const captured = captureLayerStyle(sample, title)
      system.styles[id] = captured
      if (sample.sketchFade) writeSharedStyleFade(draft, id, sample.sketchFade)
      writeSharedStyleContext(draft, id, captureSharedContext(sample))
      draft.schemaVersion = Math.max(12, draft.schemaVersion) as DesignDocument['schemaVersion']
      bumpStyleEffectsSchema(draft, captured.effects, sample.sketchFade)
      for (const node of targets) {
        const target = draft.nodes[node.id]
        if (!target || isEffectivelyLocked(draft, target.id, draftParents) || target.instance || target.instanceOrigin) continue
        applySketchLayerStyle(target, id, captured, draft)
      }
    })
    if (result.status !== 'committed') return false
    setCreating(false)
    setName('')
    return true
  }
  const update = (styleId: string) => {
    if (blocked || !styleId || !editable(styleId) || !targets[0]) return
    const ok = kind === 'text'
      ? updateTextStyleFromSource(editor, styleId, targets[0].id)
      : updateLayerStyleFromSource(editor, styleId, targets[0].id)
    if (ok) setChoosingUpdate(false)
  }
  const reset = () => {
    if (!canMutate()) return
    editor.change(kind === 'text' ? '还原字符样式' : '还原共享样式', draft => {
      const draftParents = allParents(draft)
      const draftScope = createProtectedNodeScope(draft, draftParents)
      if (selectionBlockedInDraft(draft, draftParents, draftScope)) return
      for (const node of targets) {
        const target = draft.nodes[node.id]
        if (!target || isEffectivelyLocked(draft, target.id, draftParents) || target.instance || target.instanceOrigin) continue
        if (kind === 'text') {
          if (target.kind !== 'text') continue
          const styleId = target.styleRefs?.textStyle
          const style = styleId ? draft.designSystem?.styles[styleId] : undefined
          if (!styleId || !style || style.kind !== 'text') continue
          applyAssetTextStyle(draft, target, styleId, style.value as Typography)
          delete target.sketchTextStyleOverridden
        } else {
          const styleId = target.styleRefs?.fills
          const style = styleId ? draft.designSystem?.styles[styleId] : undefined
          if (!styleId || !style || style.kind !== 'paint') continue
          applySketchLayerStyle(target, styleId, style, draft)
        }
      }
    })
  }
  const hasOverridden = targets.some(node => kind === 'text'
    ? !!node.styleRefs?.textStyle && isSketchTextStyleOverridden(doc, node)
    : !!node.styleRefs?.fills && !!node.sketchLayerStyleOverridden)
  const hasAnyStyle = targets.some(node => kind === 'text' ? !!node.styleRefs?.textStyle : !!node.styleRefs?.fills)
  const label = kind === 'text' ? (en ? 'Text Style' : '字符样式') : (en ? 'Layer Style' : '图层样式')
  const emptyLabel = kind === 'text' ? (en ? 'No Text Style' : '无字符样式') : (en ? 'No Layer Style' : '无图层样式')
  const mixedLabel = en ? 'Mixed' : tr('混合')
  const createLabel = kind === 'text' ? (en ? 'Create Text Style' : '创建字符样式') : (en ? 'Create Layer Style' : '创建图层样式')
  const updateLabel = kind === 'text' ? (en ? 'Update Text Style' : '更新字符样式') : (en ? 'Update Layer Style' : '更新图层样式')
  const resetLabel = kind === 'text' ? (en ? 'Reset Text Style' : '重置字符样式') : (en ? 'Reset Layer Style' : '重置图层样式')
  const canUpdateDirect = !mixed && editable(current)
  return <div className="sketch-multi-style" data-testid={kind === 'text' ? 'multi-sketch-text-style' : 'multi-sketch-layer-style'}>
    <label className="labeled-select">
      <span>{label}</span>
      <AppSelect
        ariaLabel={label}
        triggerTestId={kind === 'text' ? 'multi-sketch-text-style-select' : 'multi-sketch-layer-style-select'}
        menuTestId={kind === 'text' ? 'multi-sketch-text-style-menu' : 'multi-sketch-layer-style-menu'}
        disabled={blocked}
        value={mixed ? 'mixed' : current}
        options={[
          ...(mixed ? [{ value: 'mixed', label: mixedLabel, disabled: true }] : []),
          { value: '', label: emptyLabel },
          ...grouped.map(({ id, style, group }) => ({ value: id, label: style.name, group })),
        ]}
        onChange={apply}
      />
    </label>
    <div className="sketch-layer-style-actions">
      <button type="button" aria-label={createLabel} title={createLabel}
        aria-expanded={creating} disabled={blocked}
        onClick={() => { if (!blocked) { setChoosingUpdate(false); setCreating(open => !open); setName('') } }}>
        {en ? 'Create' : '创建'}
      </button>
      <button type="button" aria-label={updateLabel} title={updateLabel}
        aria-expanded={choosingUpdate}
        disabled={blocked || (mixed ? !editableStyles.length : !linkedStyle || !canUpdateDirect)}
        onClick={() => {
          if (blocked) return
          setCreating(false)
          if (canUpdateDirect) update(current)
          else setChoosingUpdate(open => !open)
        }}>
        {en ? 'Update' : '更新'}
      </button>
      <button type="button" aria-label={resetLabel} title={resetLabel}
        disabled={blocked || !hasAnyStyle || !hasOverridden}
        onClick={reset}>
        {en ? 'Reset' : '重设'}
      </button>
    </div>
    {choosingUpdate && !blocked && editableStyles.length > 0 && (
      <div className="sketch-layer-style-update">
        <label>{kind === 'text' ? (en ? 'Update Text Style with Selection' : '用所选图层更新字符样式') : (en ? 'Update Layer Style with Selection' : '用所选图层更新图层样式')}
          <MenuSelect
            label={updateLabel}
            value=""
            disabled={blocked}
            options={[
              { value: '', label, disabled: true },
              ...editableStyles.map(({ id, style, group }) => ({ value: id, label: style.name, group })),
            ]}
            onChange={id => { if (id) update(id) }}
          />
        </label>
        <button type="button" onClick={() => setChoosingUpdate(false)}>{en ? 'Cancel' : '取消'}</button>
      </div>
    )}
    {creating && !blocked && (
      <form className="sketch-layer-style-create" onSubmit={event => {
        event.preventDefault()
        create(name.trim())
      }}>
        <input autoFocus
          aria-label={kind === 'text' ? (en ? 'Text style name' : '字符样式名称') : (en ? 'Layer style name' : '图层样式名称')}
          value={name} maxLength={200} disabled={blocked}
          onChange={event => setName(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape' && !isCompositionKey(event.nativeEvent)) { event.stopPropagation(); setCreating(false) } }} />
        <button type="submit" disabled={blocked || !name.trim()}>{en ? 'Save' : '保存'}</button>
        <button type="button" onClick={() => setCreating(false)}>{en ? 'Cancel' : '取消'}</button>
      </form>
    )}
  </div>
}

/** Sketch multi-select keeps one shared layer style menu for the whole
 * selection (#5838). The Figma per-field shared style picker must not render
 * in the Sketch layout, and applying/detaching mirrors the single-selection
 * Sketch layer style contract (`styleRefs.fills` + override metadata). */
export function SketchMultiLayerStylePicker({ editor, nodes }: { editor: Editor; nodes: DesignNode[] }) {
  return <SketchMultiStylePicker editor={editor} nodes={nodes} kind="layer" />
}

export function SketchMultiTextStylePicker({ editor, nodes }: { editor: Editor; nodes: DesignNode[] }) {
  return <SketchMultiStylePicker editor={editor} nodes={nodes} kind="text" />
}
