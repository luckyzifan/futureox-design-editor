import { SketchLibraryActions } from './SketchLibraryActions'
import { assetLink, editLibrary, unlinkAsset } from './sketch-library-links'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ExternalLink, Layers, Link2Off, Paintbrush, Plus, RotateCcw, Type, Upload } from 'lucide-react'
import { emptySystem } from './design-system'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { isCompositionKey, menuOverlayOwnsEscape, modalPopoverOwnsNode } from './modal-keyboard'
import { type DesignDocument, type DesignNode, uid } from './model'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { usePropertyText } from './property-interface-messages'
import { disabledOverrideFields } from './disabled-override-fields'
import { MenuSelect } from './MenuSelect'
import { editableAsset } from './sketch-assets'
import { applySketchLayerStyle, bumpStyleEffectsSchema, captureLayerStyle, copyLayerStyle, resetSketchLayerStyle, updateSketchLayerStyle } from './sketch-layer-style'
import { captureSharedContext, readSharedStyleContext, writeSharedStyleContext } from './sketch-shared-context'
import { readSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'
import { defaultSharedCorners } from './sketch-shared-corners'
import { editAssetStyles, type Typography } from './sketch-shared-style'
import { sketchStyleGroup, sketchStyleGroupRank } from './sketch-style-groups'
import {
  applySketchTextStyle,
  createSketchTextStyle,
  detachSketchTextStyle,
  isSketchTextStyleOverridden,
  requestOpenAssetInView,
  resetSketchTextStyle,
  selectLayersUsingSharedStyle,
  updateSketchTextStyle,
} from './sketch-text-style'

export function SketchLayerStyle({ editor, node, heading }: { editor: Editor; node: DesignNode; heading?: string }) {
  const { tr, locale } = usePropertyText()
  const en = typeof locale === 'string' && locale.toLowerCase().startsWith('en')
  const doc = useSyncExternalStore(editor.subscribe, () => editor.state.doc, () => editor.state.doc)
  const page = useSyncExternalStore(editor.subscribe, () => editor.state.page, () => editor.state.page)
  const busy = useSyncExternalStore(editor.subscribe, () => editor.state.busy, () => editor.state.busy)
  const interactionActive = useSyncExternalStore(editor.subscribe, () => editor.interactionActive, () => editor.interactionActive)
  const selection = useSyncExternalStore(editor.subscribe, () => editor.state.selection, () => editor.state.selection)
  const readOnly = useEditorReadOnly(editor)
  const session = editor.sessionGeneration
  const liveNode = doc.nodes[node.id] ?? node
  const isText = liveNode.kind === 'text'
  const styles = Object.entries(doc.designSystem?.styles || {}).filter(([, style]) => style.kind === (isText ? 'text' : 'paint'))
  const currentRef = isText ? liveNode.styleRefs?.textStyle : liveNode.styleRefs?.fills
  const current = styles.find(([id]) => id === currentRef)
  const category = isText ? 'text' : 'layer'
  const linked = current && assetLink(doc, category, current[0])
  const overridden = !!current && (isText ? isSketchTextStyleOverridden(doc, liveNode) : !!liveNode.sketchLayerStyleOverridden)
  const groupedStyles = styles
    .map(([id, style]) => ({
      id,
      style,
      group: sketchStyleGroup(doc, isText ? 'text' : 'paint', id),
    }))
    .sort((a, b) => sketchStyleGroupRank(a.group) - sketchStyleGroupRank(b.group) ||
      a.group.localeCompare(b.group) || a.style.name.localeCompare(b.style.name) || a.id.localeCompare(b.id))
  const editableStyles = groupedStyles.filter(({ id }) => !!editableAsset(doc, category, id))
  const rootRef = useRef<HTMLDivElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [creating, setCreating] = useState(false), [name, setName] = useState('')
  const [choosingUpdateTarget, setChoosingUpdateTarget] = useState(false)
  useEffect(() => {
    if (!creating && !choosingUpdateTarget) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && !rootRef.current?.contains(target) && !headingRef.current?.contains(target) && !modalPopoverOwnsNode(target)) {
        setCreating(false)
        setChoosingUpdateTarget(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event)) return
      if (menuOverlayOwnsEscape() || document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      setCreating(false)
      setChoosingUpdateTarget(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [creating, choosingUpdateTarget])
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const disabledFields = liveNode.instanceOrigin ? disabledOverrideFields(doc, liveNode.id) : null
  const styleOverrideDisabled = !!disabledFields && (isText
    ? disabledFields.has('textStyle')
    : disabledFields.has('layerStyle') || disabledFields.has('fillColor'))
  const editableNow = !readOnly && !busy && !interactionActive &&
    selection.length === 1 && selection[0] === liveNode.id &&
    !isProtectedPage(doc, page) &&
    protectedNodeReason(doc, liveNode.id, protectedScope) === null &&
    !isEffectivelyLocked(doc, liveNode.id, parents) && !liveNode.instance && !styleOverrideDisabled
  useEffect(() => {
    if (!editableNow) {
      setCreating(false)
      setChoosingUpdateTarget(false)
    }
  }, [editableNow])
  const canEdit = () => editableNow && !editor.readOnly && editor.state.doc.id === doc.id && editor.sessionGeneration === session &&
    editor.state.selection.length === 1 && editor.state.selection[0] === liveNode.id &&
    !editor.state.busy && !editor.interactionActive &&
    !isProtectedPage(doc, editor.state.page) &&
    protectedNodeReason(doc, liveNode.id, protectedScope) === null &&
    !isEffectivelyLocked(doc, liveNode.id, parents) && !liveNode.instance && !styleOverrideDisabled
  const change = (label: string, edit: (document: DesignDocument, selected: DesignNode) => void) => {
    if (!canEdit() || !commitPendingEdits(editor) || !canEdit()) return false
    return editor.change(label, draft => {
      if (isProtectedPage(draft, editor.state.page)) return
      const draftParents = allParents(draft)
      const draftScope = createProtectedNodeScope(draft, draftParents)
      const selected = draft.nodes[node.id]
      if (selected && !isEffectivelyLocked(draft, selected.id, draftParents) &&
          protectedNodeReason(draft, selected.id, draftScope) === null) edit(draft, selected)
    }).status === 'committed'
  }
  const detach = () => {
    if (!current || !canEdit()) return
    if (isText) {
      detachSketchTextStyle(editor)
      return
    }
    change('解除图层样式', (draft, selected) => {
      const shared = draft.designSystem?.styles[current[0]]
      if (shared?.kind !== 'paint' || selected.styleRefs?.fills !== current[0]) return
      // Keep the displayed values including local overrides. Otherwise
      // detaching a modified layer restores the original library style.
      delete selected.sketchLayerStyleOverridden
      delete selected.styleRefs.fills
      const meta = draft.designSystem?.sketchContainers?.nodeMetadata as Record<string, { styleRefs?: Record<string, string> }> | undefined
      if (meta?.[node.id]?.styleRefs) delete meta[node.id].styleRefs!.sketchSharedStyleID
      if (!Object.keys(selected.styleRefs).length) delete selected.styleRefs
    })
  }
  const update = (id: string) => {
    if (!canEdit()) return
    const ok = isText ? updateSketchTextStyle(editor, id) : updateSketchLayerStyle(editor, id)
    if (ok) setChoosingUpdateTarget(false)
  }
  const reset = () => {
    if (!canEdit() || !current) return
    if (isText) resetSketchTextStyle(editor)
    else resetSketchLayerStyle(editor)
  }

  const labelText = isText ? (en ? 'Text Style' : '字符样式') : tr('图层样式')
  const emptyText = isText ? (en ? 'No Text Style' : '无字符样式') : tr('无图层样式')
  const createLabel = isText ? (en ? 'Create Text Style' : '创建字符样式') : tr('创建图层样式')
  const updateLabel = isText ? (en ? 'Update Text Style' : '更新字符样式') : tr('更新图层样式')
  const detachLabel = isText ? (en ? 'Detach Text Style' : '解除字符样式') : tr('解除图层样式')
  const resetLabel = en ? 'Reset Overrides' : '重设覆盖项'
  const selectLayersLabel = en ? 'Select Layers Using Style' : '选择使用此样式的图层'
  const openAssetsLabel = linked
    ? (en ? 'Open in Library' : '在组件库中打开')
    : (en ? 'Open in Assets View' : '在资源视图中打开')

  const textStyleValue = isText && current ? current[1].value as Typography : undefined
  const actionsBar = (
    <div className="sketch-layer-style-actions">
      <button type="button" aria-label={createLabel} title={createLabel} disabled={!canEdit()}
        aria-expanded={creating} onClick={() => { setChoosingUpdateTarget(false); setCreating(open => !open); setName('') }}>
        <Plus size={13} />{en ? 'Create' : '创建'}
      </button>
      <button type="button" aria-label={updateLabel} title={updateLabel} disabled={!!linked || (current ? !editableAsset(doc, category, current[0]) : !editableStyles.length) || !canEdit()}
        aria-expanded={choosingUpdateTarget} data-overridden={overridden || undefined}
        onClick={() => {
          setCreating(false)
          if (current) update(current[0])
          else setChoosingUpdateTarget(value => !value)
        }}>
        <Upload size={13} />{en ? 'Update' : '更新'}
      </button>
      <button type="button" aria-label={detachLabel} title={detachLabel} disabled={!current || !canEdit()} onClick={detach}>
        <Link2Off size={13} />{en ? 'Detach' : '解绑'}
      </button>
      {current && (
        <button type="button" aria-label={resetLabel} title={resetLabel}
          disabled={!overridden || !canEdit()} data-overridden={overridden || undefined}
          onClick={reset}>
          <RotateCcw size={13} />{en ? 'Reset' : '重设'}
        </button>
      )}
    </div>
  )

  return <>
    {heading && <h3 ref={headingRef} className="sketch-style-heading"><span>{heading}</span>{actionsBar}</h3>}
    <div ref={rootRef} className="sketch-layer-style" data-testid={isText ? 'sketch-text-style' : 'sketch-layer-style'} data-style-mode={category}>
    <label>
      {labelText}
      {isText ? <Type size={14} className="style-icon" aria-hidden /> : <Paintbrush size={14} className="style-icon" aria-hidden />}
      <MenuSelect
        label={labelText}
        testId={isText ? 'sketch-text-style-select' : 'sketch-layer-style-select'}
        value={current?.[0] || ''}
        disabled={!canEdit()}
        options={[
          { value: '', label: emptyText },
          ...groupedStyles.map(({ id, style, group }) => {
            const modified = id === currentRef && overridden
            return {
              value: id,
              label: modified ? `${style.name} *` : style.name,
              group,
              italic: modified,
              overridden: modified,
            }
          }),
        ]}
        onChange={id => {
          if (!id) { detach(); return }
          if (isText) {
            change('应用字符样式', (draft, selected) => {
              const style = draft.designSystem?.styles[id]
              if (style?.kind !== 'text') return
              applySketchTextStyle(draft, selected, id, style)
              if (draft.schemaVersion < 4) draft.schemaVersion = 4
            })
          } else {
            change('应用共享样式', (draft, selected) => {
              const style = draft.designSystem?.styles[id]
              if (style?.kind !== 'paint') return
              applySketchLayerStyle(selected, id, style, draft)
            })
          }
        }}
      />
    </label>
    {!heading && actionsBar}
    {current && !linked && (
      <div className="sketch-style-include-flags">
        {isText && textStyleValue ? (
          <>
            <label className="check-row">
              <input type="checkbox" data-testid="sketch-text-style-include-color" disabled={!canEdit()} checked={textStyleValue.includeColor !== false}
                onChange={e => {
                  if (!canEdit()) return
                  const include = e.currentTarget.checked
                  editAssetStyles(editor, doc, [current[0]], style => {
                    const val = style.value as Typography
                    if (include) delete val.includeColor
                    else val.includeColor = false
                  })
                }} />
              {en ? 'Include Color' : '包括颜色'}
            </label>
            <label className="check-row">
              <input type="checkbox" data-testid="sketch-text-style-include-alignment" disabled={!canEdit()} checked={textStyleValue.includeAlignment !== false}
                onChange={e => {
                  if (!canEdit()) return
                  const include = e.currentTarget.checked
                  editAssetStyles(editor, doc, [current[0]], style => {
                    const val = style.value as Typography
                    if (include) delete val.includeAlignment
                    else val.includeAlignment = false
                  })
                }} />
              {en ? 'Include Alignment' : '包括对齐'}
            </label>
          </>
        ) : (
          <label className="check-row">
            <input type="checkbox" data-testid="sketch-layer-style-include-corners" disabled={!canEdit()} checked={!!current[1].sketchCorners?.enabled}
              onChange={e => {
                if (!canEdit()) return
                const enabled = e.currentTarget.checked
                editAssetStyles(editor, doc, [current[0]], style => {
                  ;(style.sketchCorners ??= defaultSharedCorners()).enabled = enabled
                })
              }} />
            {en ? 'Include Corners' : '包括圆角'}
          </label>
        )}
      </div>
    )}
    {current && (
      <div className="sketch-layer-style-links">
        <button type="button" aria-label={selectLayersLabel} title={selectLayersLabel}
          onClick={() => selectLayersUsingSharedStyle(editor, { category, styleId: current[0] })}>
          <Layers size={13} />{selectLayersLabel}
        </button>
        <button type="button" aria-label={openAssetsLabel} title={openAssetsLabel}
          onClick={() => {
            if (linked) editLibrary(editor, linked)
            else requestOpenAssetInView(category, current[0])
          }}>
          <ExternalLink size={13} />{openAssetsLabel}
        </button>
      </div>
    )}
    {linked && <SketchLibraryActions editor={editor} category={category} id={linked.id} />}
    {linked && overridden && <button type="button"
      disabled={!canEdit() || (!isText && (!!node.styleRefs?.strokes || !!node.styleRefs?.effects))}
      onClick={() => { if (canEdit() && commitPendingEdits(editor)) unlinkAsset(editor, doc, linked, node.id) }}>
      {en ? 'Unlink and Update Style' : '取消关联并更新样式'}
    </button>}
    {choosingUpdateTarget && editableStyles.length > 0 && <div className="sketch-layer-style-update">
      <label>{isText ? (en ? 'Update Text Style with Selection' : '用所选图层更新字符样式') : tr('用所选图层更新样式')}
        <MenuSelect
          label={isText ? (en ? 'Update Text Style with Selection' : '用所选图层更新字符样式') : tr('用所选图层更新样式')}
          value=""
          disabled={!canEdit()}
          options={[
            {
              value: '',
              label: labelText,
              disabled: true,
            },
            ...editableStyles.map(({ id, style, group }) => ({ value: id, label: style.name, group })),
          ]}
          onChange={id => { if (id) update(id) }}
        />
      </label>
      <button type="button" onClick={() => setChoosingUpdateTarget(false)}>{en ? 'Cancel' : '取消'}</button>
    </div>}
    {creating && <form onSubmit={event => {
      event.preventDefault()
      const title = name.trim()
      if (!title || !canEdit()) return
      if (isText) {
        if (createSketchTextStyle(editor, title)) { setCreating(false); setName('') }
        return
      }
      if (change('保存共享样式', (draft, selected) => {
        const system = (draft.designSystem ??= emptySystem()), id = uid()
        const previous = system.styles[selected.styleRefs?.fills || '']
        if (previous?.kind === 'paint' && !selected.sketchLayerStyleOverridden) {
          const prevId = selected.styleRefs?.fills
          copyLayerStyle(selected, previous, prevId ? readSharedStyleFade(draft, prevId) : undefined, draft, prevId ? readSharedStyleContext(draft, prevId) : undefined)
        }
        delete selected.sketchLayerStyleOverridden
        const captured = captureLayerStyle(selected, title)
        system.styles[id] = captured
        if (selected.sketchFade) writeSharedStyleFade(draft, id, selected.sketchFade)
        writeSharedStyleContext(draft, id, captureSharedContext(selected))
        selected.styleRefs = { ...selected.styleRefs, fills: id }
        draft.schemaVersion = Math.max(12, draft.schemaVersion) as DesignDocument['schemaVersion']
        bumpStyleEffectsSchema(draft, captured.effects, selected.sketchFade)
      })) { setCreating(false); setName('') }
    }}>
      <input autoFocus aria-label={isText ? (en ? 'Text style name' : '字符样式名称') : (en ? 'Layer style name' : '图层样式名称')} value={name} maxLength={200}
        onChange={event => setName(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape' && !isCompositionKey(event.nativeEvent)) { event.stopPropagation(); setCreating(false) }
        }} />
      <button type="submit" disabled={!name.trim() || !canEdit()}>{en ? 'Save' : '保存'}</button>
    </form>}
  </div>
  </>
}
