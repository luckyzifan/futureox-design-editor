import { useMemo, useRef, useState } from 'react'
import { assetDescription } from './sketch-assets'
import { SketchAssetPicker } from './SketchAssetPicker'
import { placeSketchTemplate, sketchTemplates } from './sketch-templates'
import { sketchComponentEntries } from './sketch-variants'
import type { Editor } from './engine'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { insertKeyboardPlacedNode, keyboardPlacedNode } from './keyboard-placement'
import { defaultTextStyle, type Point, type TextStyle } from './model'
import { commitPendingEdits } from './pending-edits'

export type SketchInsertionAnchor = {
  documentId: string
  page: string
  generation: number
  point: Point
  kind: 'text' | 'symbol' | 'frame-template' | 'graphic-template'
}

export function SketchInsertionDialog({ editor, anchor, onClose }: {
  editor: Editor
  anchor: SketchInsertionAnchor
  onClose: () => void
}) {
  const { locale, sketchHideInsertWindow } = useInterfacePreferences()
  const en = locale === 'en'
  const symbol = anchor.kind === 'symbol'
  const frameTemplate = anchor.kind === 'frame-template'
  const graphicTemplate = anchor.kind === 'graphic-template'
  const template = frameTemplate || graphicTemplate
  const [sourceFilter, setSourceFilter] = useState<'all' | 'document' | string>('all')
  const insertCount = useRef(0)
  const doc = editor.authoredDocument
  const installedStyles = doc.designSystem?.sketchContainers?.sketchInstalledStyles as Record<string, string> | undefined
  const libraries = useMemo(() => Object.entries(doc.designSystem?.libraries ?? {}).map(([libId, lib]) => ({
    id: libId,
    name: lib.name || libId,
    componentIds: new Set([...lib.componentIds, ...Object.values(lib.nodeMap)]),
  })), [doc.designSystem?.libraries])
  const entries = symbol
    ? sketchComponentEntries(doc)
    : template
      ? sketchTemplates(doc, graphicTemplate).map(({ node }) => ({ id: node.id, name: node.name }))
      : Object.entries(doc.designSystem?.styles ?? {})
          .flatMap(([id, style]) => style.kind === 'text' ? [{ id, name: style.name }] : [])
  const category = symbol ? 'symbols' : frameTemplate ? 'frames' : graphicTemplate ? 'graphics' : 'text'
  const candidates = entries.flatMap(entry => {
    const owner = libraries.find(lib => (symbol || template)
      ? lib.componentIds.has(entry.id)
      : (entry.id.startsWith(`${lib.id}/`) || installedStyles?.[entry.id] === lib.id))
    if (sourceFilter === 'document' && owner) return []
    if (sourceFilter !== 'all' && sourceFilter !== 'document' && owner?.id !== sourceFilter) return []
    return [{
      ...entry,
      source: owner?.name,
      keywords: assetDescription(doc, category, entry.id),
    }]
  })
  const unavailable = en ? 'Finish the current edit and try again.' : '请先完成当前编辑。'
  const ownsAnchor = () => editor.sessionGeneration === anchor.generation &&
    editor.state.doc.id === anchor.documentId && editor.state.page === anchor.page &&
    !editor.state.busy && !editor.interactionActive
  const insert = (id: string) => {
    if (!ownsAnchor() || !commitPendingEdits(editor) || !ownsAnchor())
      return en ? 'The document changed. Reopen the picker.' : '文档已变化，请重新打开选择器。'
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
    const layer = keyboardPlacedNode('text', targetPoint, editor.state.snapPixels)
    const result = editor.change('置入文字样式', draft => {
      const style = draft.designSystem?.styles[id]
      if (style?.kind !== 'text') throw new Error(en ? 'The text style is unavailable.' : '此文字样式已不可用。')
      const { fontSize, ...typography } = style.value as Partial<TextStyle> & { fontSize?: number }
      layer.textStyle = { ...defaultTextStyle(), ...typography }
      if (typeof fontSize === 'number' && Number.isFinite(fontSize) && fontSize >= 1 && fontSize <= 4096)
        layer.fontSize = fontSize
      layer.styleRefs = { textStyle: id }
      insertKeyboardPlacedNode(draft, anchor.page, layer)
    }, [layer.id])
    if (result.status === 'committed') {
      insertCount.current += 1
      editor.set({ tool: 'select' })
      return
    }
    return result.status === 'rejected' ? result.message : unavailable
  }
  const sourceControl = libraries.length > 0 ? (
    <label className="sketch-insert-source">
      <span>{en ? 'Source' : '来源'}</span>
      <select aria-label={en ? 'Insert source' : '组件来源'} value={sourceFilter}
        onChange={e => setSourceFilter(e.target.value)}>
        <option value="all">{en ? 'All Libraries' : '全部资源库'}</option>
        <option value="document">{en ? 'Current Document' : '当前文档'}</option>
        {libraries.map(lib => <option key={lib.id} value={lib.id}>{lib.name}</option>)}
      </select>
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
  if (frameTemplate) return <SketchAssetPicker title={en ? 'Insert Frame Template' : '插入画框模板'}
    floating closeOnChoose={sketchHideInsertWindow}
    headerControls={sourceControl} footerControls={hideToggle}
    searchLabel={en ? 'Search frame templates' : '搜索画框模板'} emptyLabel={en ? 'No frame templates found' : '没有可置入的画框模板'}
    confirmLabel={en ? 'Insert' : '置入'} candidates={candidates} onChoose={insert} onClose={onClose} />
  if (graphicTemplate) return <SketchAssetPicker title={en ? 'Insert Graphic Template' : '插入图形模板'}
    floating closeOnChoose={sketchHideInsertWindow}
    headerControls={sourceControl} footerControls={hideToggle}
    searchLabel={en ? 'Search graphic templates' : '搜索图形模板'} emptyLabel={en ? 'No graphic templates found' : '没有可置入的图形模板'}
    confirmLabel={en ? 'Insert' : '置入'} candidates={candidates} onChoose={insert} onClose={onClose} />
  if (symbol) return <SketchAssetPicker title={en ? 'Insert Component' : '置入组件'}
    floating closeOnChoose={sketchHideInsertWindow}
    headerControls={sourceControl} footerControls={hideToggle}
    searchLabel={en ? 'Search components' : '搜索组件'} emptyLabel={en ? 'No components found' : '没有可置入的组件'}
    confirmLabel={en ? 'Insert' : '置入'} candidates={candidates} onChoose={insert} onClose={onClose} />
  return <SketchAssetPicker title={en ? 'Insert Text Style' : '置入文字样式'}
    floating closeOnChoose={sketchHideInsertWindow}
    headerControls={sourceControl} footerControls={hideToggle}
    searchLabel={en ? 'Search text styles' : '搜索文字样式'} emptyLabel={en ? 'No text styles found' : '没有匹配的文字样式'}
    confirmLabel={en ? 'Insert' : '置入'} candidates={candidates} onChoose={insert} onClose={onClose} />
}
