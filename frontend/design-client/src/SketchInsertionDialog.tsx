import { useEditorReadOnly } from './editor-selectors'
import { SketchSelect } from './SketchSelect'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { assetDescription, directory } from './sketch-assets'
import { SketchAssetPicker } from './SketchAssetPicker'
import type { SketchComponentCategory } from './sketch-component-categories'
import { SketchAssetPreview } from './SketchAssetPreview'
import { placeSketchTemplate, sketchTemplates } from './sketch-templates'
import { sketchAssetVariants, sketchComponentEntries } from './sketch-variants'
import type { Editor } from './engine'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { insertKeyboardPlacedNode, keyboardPlacedNode } from './keyboard-placement'
import type { Effect, Point } from './model'
import { cloneValue } from './draft'
import { applyAssetTextStyle, type Typography } from './sketch-shared-style'
import { applySketchLayerStyle } from './sketch-layer-style'
import { commitPendingEdits } from './pending-edits'
import { assetLink } from './sketch-library-links'
import { allSketchLibraries, sketchAssetOwner, sketchLibraryDisabledForDocument } from './sketch-library-external'
import { sketchLibraryRegistryRevision, subscribeSketchLibraryRegistry } from './sketch-library-registry'
import { requestSettingsSection } from './settings-section'
import { isProtectedPage } from './fig-document'

export type SketchInsertionAnchor = {
  documentId: string
  page: string
  generation: number
  point: Point
  kind: 'text' | 'symbol' | 'frame-template' | 'graphic-template' | 'layer' | 'layer-style' | 'paint'
}

export function SketchInsertionDialog({ editor, anchor, onClose }: {
  editor: Editor
  anchor: SketchInsertionAnchor
  onClose: () => void
}) {
  const { locale, sketchHideInsertWindow } = useInterfacePreferences()
  const libraryRevision = useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const en = locale === 'en'
  const symbol = anchor.kind === 'symbol'
  const frameTemplate = anchor.kind === 'frame-template'
  const graphicTemplate = anchor.kind === 'graphic-template'
  const layerStyle = anchor.kind === 'layer' || anchor.kind === 'layer-style' || anchor.kind === 'paint'
  const template = frameTemplate || graphicTemplate
  const [requestedSource, setSourceFilter] = useState('all')
  const [allowDisabled, setAllowDisabled] = useState(false)
  const insertCount = useRef(0)
  const doc = useSyncExternalStore(editor.subscribe, () => editor.authoredDocument)
  const readOnly = useEditorReadOnly(editor)
  const interactionBlocked = useSyncExternalStore(
    editor.subscribe,
    () => editor.state.busy || editor.interactionActive,
    () => editor.state.busy || editor.interactionActive,
  )
  const insertionBlocked = () => editor.readOnly || isProtectedPage(editor.authoredDocument, anchor.page)
  const disableConfirm = readOnly || interactionBlocked || editor.state.busy || editor.interactionActive || isProtectedPage(doc, anchor.page)
  const libraries = useMemo(() => allSketchLibraries(doc)
    .filter(lib => !sketchLibraryDisabledForDocument(doc, lib.id)), [doc, libraryRevision])
  const sourceFilter = requestedSource === 'document' || libraries.some(lib => lib.id === requestedSource)
    ? requestedSource : 'all'
  useEffect(() => {
    if (requestedSource !== sourceFilter) setSourceFilter(sourceFilter)
  }, [requestedSource, sourceFilter])
  const entries = symbol
    ? sketchComponentEntries(doc)
    : template
      ? sketchTemplates(doc, graphicTemplate).map(({ node }) => ({ id: node.id, name: node.name }))
      : Object.entries(doc.designSystem?.styles ?? {})
          .flatMap(([id, style]) => layerStyle
            ? (style.kind === 'paint' || style.kind === 'effect' ? [{ id, name: style.name }] : [])
            : (style.kind === 'text' ? [{ id, name: style.name }] : []))
  const category: SketchComponentCategory = symbol ? 'symbols' : frameTemplate ? 'frames' : graphicTemplate ? 'graphics' : layerStyle ? 'layer' : 'text'
  const ownerFor = (id: string) => {
    const owner = sketchAssetOwner(doc, category, id)
    if (owner) return owner
    const link = assetLink(doc, category, id)
    return link ? { id: link.library, name: allSketchLibraries(doc).find(lib => lib.id.toLowerCase() === link.library.toLowerCase())?.name ?? link.library } : undefined
  }
  const resolved = entries.map(entry => {
    const owner = ownerFor(entry.id)
    const disabled = !!owner && sketchLibraryDisabledForDocument(doc, owner.id)
    return { ...entry, owner, disabled }
  })
  const hiddenDisabled = resolved.some(entry => entry.disabled)
  const candidates = resolved.flatMap(entry => {
    const owner = entry.owner
    if (entry.disabled && !allowDisabled) return []
    if (sourceFilter === 'document' && owner) return []
    if (sourceFilter !== 'all' && sourceFilter !== 'document' && owner?.id.toLowerCase() !== sourceFilter.toLowerCase()) return []
    const variantInfo = category === 'symbols' ? sketchAssetVariants(doc, entry.id) : undefined
    const variantCount = variantInfo && variantInfo.members.length > 1 ? variantInfo.members.length : undefined
    const sourceName = owner?.name
    return [{
      id: entry.id,
      name: entry.name,
      source: sourceName && entry.disabled ? `${sourceName} · ${en ? 'Disabled' : '已停用'}` : sourceName,
      keywords: assetDescription(doc, category, entry.id),
      group: [sourceName ?? '', directory(entry.name)].filter(Boolean).join('/'),
      ...(variantCount ? { variantCount } : {}),
      preview: <SketchAssetPreview doc={doc} item={{ id: entry.id, name: entry.name }} category={category} icon={<span aria-hidden="true" />} backdrop="checker" />,
    }]
  })
  const unavailable = en ? 'Finish the current edit and try again.' : '请先完成当前编辑。'
  const ownsAnchor = () => editor.sessionGeneration === anchor.generation &&
    editor.state.doc.id === anchor.documentId && editor.state.page === anchor.page &&
    !editor.state.busy && !editor.interactionActive
  const insert = (id: string) => {
    if (insertionBlocked()) return en ? 'This page is read-only.' : '此页面为只读。'
    if (!ownsAnchor() || !commitPendingEdits(editor) || !ownsAnchor())
      return en ? 'The document changed. Reopen the picker.' : '文档已变化，请重新打开选择器。'
    if (insertionBlocked()) return en ? 'This page is read-only.' : '此页面为只读。'
    if (template) {
      const placed = placeSketchTemplate(editor, id)
      if (placed) {
        insertCount.current += 1
        return
      }
      return en ? 'This template is unavailable.' : '此模板已不可用。'
    }
    const step = insertCount.current * 24
    const targetPoint = { x: anchor.point.x + step, y: anchor.point.y + step }
    if (symbol) {
      const source = editor.authoredDocument.nodes[id]
      if (!source?.component || source.instanceOrigin)
        return en ? 'The component is unavailable.' : '此组件已不可用。'
      const inserted = editor.insertComponent(id, targetPoint)
      if (editor.state.doc.nodes[inserted]?.instance?.componentId === id) {
        insertCount.current += 1
        editor.set({ tool: 'select' })
        return
      }
      return unavailable
    }
    const layer = layerStyle
      ? keyboardPlacedNode('rectangle', targetPoint, editor.state.snapPixels)
      : keyboardPlacedNode('text', targetPoint, editor.state.snapPixels)
    const result = editor.change(layerStyle ? (en ? 'Insert layer style' : '置入图层样式') : (en ? 'Insert text style' : '置入文字样式'), draft => {
      const style = draft.designSystem?.styles[id]
      if (layerStyle) {
        if (style?.kind !== 'paint' && style?.kind !== 'effect') throw new Error(en ? 'The layer style is unavailable.' : '此图层样式已不可用。')
        insertKeyboardPlacedNode(draft, anchor.page, layer)
        const placed = draft.nodes[layer.id]
        placed.name = style.name
        if (style.kind === 'paint') applySketchLayerStyle(placed, id, style, draft)
        else {
          placed.effects = cloneValue(style.value as Effect[])
          placed.styleRefs = { ...placed.styleRefs, effects: id }
        }
        if (draft.schemaVersion < 12) draft.schemaVersion = 12
        return
      }
      if (style?.kind !== 'text') throw new Error(en ? 'The text style is unavailable.' : '此文字样式已不可用。')
      insertKeyboardPlacedNode(draft, anchor.page, layer)
      const placed = draft.nodes[layer.id]
      placed.name = style.name
      placed.text = style.name
      applyAssetTextStyle(draft, placed, id, style.value as Typography)
      placed.styleRefs = { ...placed.styleRefs, textStyle: id }
      if (draft.schemaVersion < 4) draft.schemaVersion = 4
    }, [layer.id])
    if (result.status === 'committed') {
      insertCount.current += 1
      editor.set({ tool: 'select' })
      return
    }
    return result.status === 'rejected' ? result.message : unavailable
  }
  const enabledLibraries = libraries
  const sourceControl = enabledLibraries.length > 0 ? (
    <label className="sketch-insert-source">
      <span>{en ? 'Source' : '来源'}</span>
      <SketchSelect aria-label={en ? 'Insert source' : '组件来源'} value={sourceFilter}
        onChange={e => setSourceFilter(e.target.value)}>
        <option value="all">{en ? 'All Libraries' : '全部资源库'}</option>
        <option value="document">{en ? 'Current Document' : '当前文档'}</option>
        {enabledLibraries.map(lib => <option key={lib.id} value={lib.id}>{lib.name}</option>)}
      </SketchSelect>
    </label>
  ) : null
  const hideToggle = (
    <label className="sketch-insert-hide-toggle">
      <input type="checkbox" checked={sketchHideInsertWindow}
        data-testid="sketch-insert-hide-after"
        onChange={e => interfacePreference.set({ sketchHideInsertWindow: e.target.checked })} />
      <span>{en ? 'Hide the Insert Window after inserting Components.' : '置入组件后隐藏窗口'}</span>
    </label>
  )
  const guidance = hiddenDisabled && !allowDisabled && sourceFilter === 'all' ? {
    kind: 'disabled' as const,
    message: en ? 'Some assets are hidden because their library is disabled or missing.' : '部分资源已隐藏，因为其组件库已停用或缺失。',
    allowLabel: en ? 'Insert anyway' : '仍然置入',
    onAllow: () => setAllowDisabled(true),
    settingsLabel: en ? 'Open settings' : '打开设置',
    onOpenSettings: () => { requestSettingsSection('libraries'); onClose() },
  } : undefined
  const pickerProps = {
    floating: true,
    closeOnChoose: sketchHideInsertWindow,
    disableConfirm,
    doc,
    category,
    headerControls: sourceControl,
    footerControls: hideToggle,
    candidates,
    onChoose: insert,
    onClose,
    guidance,
  }
  if (frameTemplate) return <SketchAssetPicker title={en ? 'Insert Frame Template' : '插入画框模板'} {...pickerProps}
    searchLabel={en ? 'Search frame templates' : '搜索画框模板'} emptyLabel={en ? 'No frame templates found' : '没有可置入的画框模板'}
    confirmLabel={en ? 'Insert' : '置入'} />
  if (graphicTemplate) return <SketchAssetPicker title={en ? 'Insert Graphic Template' : '插入图形模板'} {...pickerProps}
    searchLabel={en ? 'Search graphic templates' : '搜索图形模板'} emptyLabel={en ? 'No graphic templates found' : '没有可置入的图形模板'}
    confirmLabel={en ? 'Insert' : '置入'} />
  if (symbol) return <SketchAssetPicker title={en ? 'Insert Component' : '置入组件'} {...pickerProps}
    searchLabel={en ? 'Search components' : '搜索组件'} emptyLabel={en ? 'No components found' : '没有可置入的组件'}
    confirmLabel={en ? 'Insert' : '置入'} />
  if (layerStyle) return <SketchAssetPicker title={en ? 'Insert Layer Style' : '置入图层样式'} {...pickerProps}
    searchLabel={en ? 'Search layer styles' : '搜索图层样式'} emptyLabel={en ? 'No layer styles found' : '没有匹配的图层样式'}
    confirmLabel={en ? 'Insert' : '置入'} />
  return <SketchAssetPicker title={en ? 'Insert Text Style' : '置入文字样式'} {...pickerProps}
    searchLabel={en ? 'Search text styles' : '搜索文字样式'} emptyLabel={en ? 'No text styles found' : '没有匹配的文字样式'}
    confirmLabel={en ? 'Insert' : '置入'} />
}
