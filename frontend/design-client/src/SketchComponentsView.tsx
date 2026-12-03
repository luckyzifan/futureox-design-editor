import { Component, Frame, LayoutGrid, List, Paintbrush, Plus, Search, SquareDashed, SwatchBook, Type } from 'lucide-react'
import { useContext, useId, useMemo, useState, useSyncExternalStore, type RefObject } from 'react'
import { sketchTemplateSection, tileSketchSection } from './sketch-sections'
import { sketchComponentEntries } from './sketch-variants'
import { validColor } from './color'
import { emptySystem, variableValue } from './design-system'
import { cloneValue } from './draft'
import { duplicateGraph } from './duplicate-graph'
import type { Editor } from './engine'
import { framePlacementRight } from './frame-presets'
import { insertKeyboardPlacedNode, keyboardPlacedNode, keyboardPlacementPoint } from './keyboard-placement'
import { defaultTextStyle, paint, uid, type DesignDocument, type DesignNode, type Effect, type Point, type TextStyle } from './model'
import { PendingEditContext } from './pending-edit-context'
import { commitPendingEdits } from './pending-edits'
import { usePropertyText } from './property-interface-messages'
import { lookupDocumentEditor, rememberDocumentEditor } from './sketch-document-editor'
import { applySketchLayerStyle } from './sketch-layer-style'
import { clearWholeTextRunColor } from './text'

export const sketchComponentCategories = [
  ['symbols', '组件', Component],
  ['text', '文本样式', Type],
  ['layer', '图层样式', Paintbrush],
  ['color', '颜色变量', SwatchBook],
  ['frames', '画框模板', Frame],
  ['graphics', '图形模板', SquareDashed],
] as const
export type SketchComponentCategory = typeof sketchComponentCategories[number][0]
export type SketchComponentsViewMode = 'list' | 'grid'
type Item = { id: string; name: string; detail?: string; color?: string }

const noopSubscribe = () => () => {}

function itemsFor(doc: DesignDocument, category: SketchComponentCategory): Item[] {
  const system = doc.designSystem
  if (category === 'text' || category === 'layer') {
    const kind = category === 'text' ? 'text' : 'paint'
    return Object.entries(system?.styles ?? {}).flatMap(([id, style]) =>
      style.kind === kind || (category === 'layer' && style.kind === 'effect') ? [{ id, name: style.name }] : [])
  }
  if (category === 'color') {
    if (!system) return []
    return Object.entries(system.variables).flatMap(([id, variable]) => {
      if (variable.kind !== 'color') return []
      let color: unknown
      try { color = variableValue(system, id) } catch { /* The name is still available. */ }
      return [{ id, name: variable.name, color: typeof color === 'string' ? color : undefined, detail: typeof color === 'string' ? color : undefined }]
    })
  }
  const libraryNodes = new Set(Object.values(system?.libraries ?? {})
    .flatMap(library => [...library.componentIds, ...Object.values(library.nodeMap)]))
  if (category === 'symbols') return sketchComponentEntries(doc).filter(item => !libraryNodes.has(item.id))
    .map(item => ({ ...item, detail: Object.values(doc.nodes[item.id].component!.variants).join(' / ') }))
  return Object.values(doc.nodes).flatMap(node => {
    if (node.instanceOrigin || libraryNodes.has(node.id)) return []
    if (!node.sketchTemplate || (category === 'graphics') !== !!node.graphic) return []
    return [{ id: node.id, name: node.name, detail: `${node.width} × ${node.height}` }]
  })
}

function placementPoint(editor: Editor): Point {
  const host = globalThis.document?.querySelector<HTMLElement>('[data-testid="canvas"]')
  const width = host?.clientWidth && host.clientWidth > 0 ? host.clientWidth : 800
  const height = host?.clientHeight && host.clientHeight > 0 ? host.clientHeight : 600
  try {
    return keyboardPlacementPoint(editor.state.view, { width, height }, editor.state.snapPixels)
  } catch {
    return { x: 100, y: 100 }
  }
}

function collectSubgraph(doc: DesignDocument, rootId: string): Record<string, DesignNode> {
  const nodes: Record<string, DesignNode> = {}
  const stack = [rootId]
  while (stack.length) {
    const current = stack.pop()!
    if (nodes[current] || !doc.nodes[current]) continue
    nodes[current] = doc.nodes[current]
    for (const child of doc.nodes[current].children) stack.push(child)
  }
  return nodes
}

export function SketchComponentsView({ document: sourceDocument, editor: propEditor, category, onCategory, searchField, onInsert }: {
  document: DesignDocument
  editor?: Editor
  category: SketchComponentCategory
  onCategory: (category: SketchComponentCategory) => void
  searchField: RefObject<HTMLInputElement | null>
  onInsert: (id: string) => void
}) {
  const { tr, locale } = usePropertyText()
  const en = locale === 'en'
  const contextEditor = useContext(PendingEditContext)
  const activeEditor = propEditor ?? contextEditor ?? lookupDocumentEditor(sourceDocument)
  useSyncExternalStore(activeEditor ? activeEditor.subscribe : noopSubscribe, () => activeEditor ? activeEditor.panelSnapshot() : null)
  if (activeEditor) rememberDocumentEditor(activeEditor)
  const document = activeEditor ? activeEditor.authoredDocument : sourceDocument

  const id = useId()
  const [query, setQuery] = useState('')
  const [viewMode, setViewMode] = useState<SketchComponentsViewMode>('list')
  const [creatingColor, setCreatingColor] = useState(false)
  const [colorName, setColorName] = useState('')
  const [colorValue, setColorValue] = useState('#007aff')

  const items = useMemo(() => itemsFor(document, category), [document, category])
  const needle = query.trim().toLocaleLowerCase()
  const visible = items.filter(item => `${item.name} ${item.detail ?? ''}`.toLocaleLowerCase().includes(needle))
  const active = sketchComponentCategories.find(([key]) => key === category)!
  const Icon = active[2]

  const canMutate = () => !!activeEditor && !activeEditor.state.busy && !activeEditor.interactionActive && commitPendingEdits(activeEditor)
  const returnToCanvas = () => {
    globalThis.document?.querySelector<HTMLButtonElement>(
      '.sketch-workspace-switch button[aria-label="显示画布"], .sketch-workspace-switch button[aria-label="Show canvas"]',
    )?.click()
  }

  const selectedIds = activeEditor?.state.selection ?? []
  const selectedTextIds = activeEditor
    ? selectedIds.filter(nodeId => {
        const target = activeEditor.state.doc.nodes[nodeId]
        return target?.kind === 'text' && !target.locked
      })
    : []
  const selectedStyleTargetIds = activeEditor
    ? selectedIds.filter(nodeId => {
        const target = activeEditor.state.doc.nodes[nodeId]
        return !!target && target.kind !== 'slice' && !target.locked && !target.instance && !target.instanceOrigin
      })
    : []
  const selectedColorTargetIds = activeEditor
    ? selectedIds.filter(nodeId => {
        const target = activeEditor.state.doc.nodes[nodeId]
        return !!target && target.kind !== 'slice' && !target.locked
      })
    : []

  const applyTextStyle = (styleId: string) => {
    if (!activeEditor || !selectedTextIds.length || !canMutate()) return
    const result = activeEditor.change('应用文字样式', draft => {
      const style = draft.designSystem?.styles[styleId]
      if (style?.kind !== 'text') return
      const { fontSize, ...typography } = style.value as Partial<TextStyle> & { fontSize?: number }
      for (const targetId of selectedTextIds) {
        const node = draft.nodes[targetId]
        if (!node || node.kind !== 'text' || node.locked) continue
        node.textStyle = { ...defaultTextStyle(), ...node.textStyle, ...typography }
        if (typeof fontSize === 'number' && Number.isFinite(fontSize) && fontSize >= 1 && fontSize <= 4096)
          node.fontSize = fontSize
        node.styleRefs = { ...node.styleRefs, textStyle: styleId }
      }
      if (draft.schemaVersion < 4) draft.schemaVersion = 4
    })
    if (result.status === 'committed' || result.status === 'unchanged') returnToCanvas()
  }

  const insertTextStyle = (styleId: string) => {
    if (!activeEditor || !canMutate()) return
    const point = placementPoint(activeEditor)
    const layer = keyboardPlacedNode('text', point, activeEditor.state.snapPixels)
    const result = activeEditor.change('置入文字样式', draft => {
      const style = draft.designSystem?.styles[styleId]
      if (style?.kind !== 'text') return
      const { fontSize, ...typography } = style.value as Partial<TextStyle> & { fontSize?: number }
      layer.name = style.name
      layer.text = style.name
      layer.textStyle = { ...defaultTextStyle(), ...typography }
      if (typeof fontSize === 'number' && Number.isFinite(fontSize) && fontSize >= 1 && fontSize <= 4096)
        layer.fontSize = fontSize
      layer.styleRefs = { textStyle: styleId }
      if (draft.schemaVersion < 4) draft.schemaVersion = 4
      insertKeyboardPlacedNode(draft, activeEditor.state.page, layer)
    }, [layer.id])
    if (result.status === 'committed') {
      activeEditor.set({ tool: 'select' })
      returnToCanvas()
    }
  }

  const applyLayerStyle = (styleId: string) => {
    if (!activeEditor || !selectedStyleTargetIds.length || !canMutate()) return
    const result = activeEditor.change('应用共享样式', draft => {
      const style = draft.designSystem?.styles[styleId]
      if (!style || (style.kind !== 'paint' && style.kind !== 'effect')) return
      for (const targetId of selectedStyleTargetIds) {
        const node = draft.nodes[targetId]
        if (!node || node.locked || node.instance || node.instanceOrigin) continue
        if (style.kind === 'paint') applySketchLayerStyle(node, styleId, style)
        else {
          node.effects = cloneValue(style.value as Effect[])
          node.styleRefs = { ...node.styleRefs, effects: styleId }
        }
      }
      if (draft.schemaVersion < 4) draft.schemaVersion = 4
    })
    if (result.status === 'committed' || result.status === 'unchanged') returnToCanvas()
  }

  const insertLayerStyle = (styleId: string) => {
    if (!activeEditor || !canMutate()) return
    const point = placementPoint(activeEditor)
    const layer = keyboardPlacedNode('rectangle', point, activeEditor.state.snapPixels)
    const result = activeEditor.change('置入图层样式', draft => {
      const style = draft.designSystem?.styles[styleId]
      if (!style || (style.kind !== 'paint' && style.kind !== 'effect')) return
      layer.name = style.name
      if (style.kind === 'paint') applySketchLayerStyle(layer, styleId, style)
      else {
        layer.effects = cloneValue(style.value as Effect[])
        layer.styleRefs = { effects: styleId }
      }
      if (draft.schemaVersion < 4) draft.schemaVersion = 4
      insertKeyboardPlacedNode(draft, activeEditor.state.page, layer)
    }, [layer.id])
    if (result.status === 'committed') {
      activeEditor.set({ tool: 'select' })
      returnToCanvas()
    }
  }

  const applyOrInsertColor = (item: Item, forceInsert = false) => {
    if (!activeEditor || !item.color || !validColor(item.color) || !canMutate()) return
    const swatchColor = item.color
    if (!forceInsert && selectedColorTargetIds.length > 0) {
      activeEditor.updateProperties(selectedColorTargetIds, node => {
        if (node.kind === 'slice' || node.locked) return
        if (node.fills.length) {
          node.fills[0] = { ...node.fills[0], kind: 'solid', color: swatchColor, visible: true }
        } else {
          node.fills = [paint(swatchColor)]
        }
        clearWholeTextRunColor(node)
      }, '应用颜色变量')
      returnToCanvas()
      return
    }
    const point = placementPoint(activeEditor)
    const layer = keyboardPlacedNode('rectangle', point, activeEditor.state.snapPixels)
    layer.name = item.name
    layer.fills = [paint(swatchColor)]
    const result = activeEditor.change('置入颜色色板', draft => {
      insertKeyboardPlacedNode(draft, activeEditor.state.page, layer)
    }, [layer.id])
    if (result.status === 'committed') {
      activeEditor.set({ tool: 'select' })
      returnToCanvas()
    }
  }

  const insertTemplate = (templateId: string) => {
    if (!activeEditor || !canMutate()) return
    const source = activeEditor.authoredDocument.nodes[templateId]
    if (!source) return
    let createdId = ''
    const section = sketchTemplateSection(activeEditor)
    const result = activeEditor.change('置入画框模板', draft => {
      const template = draft.nodes[templateId]
      if (!template) return
      const subgraph = collectSubgraph(draft, templateId)
      const pageId = activeEditor.state.page
      let nextX = template.transform[4] + template.width + 64
      try {
        const right = framePlacementRight(draft, pageId)
        if (Number.isFinite(right)) nextX = right + 64
      } catch {}
      const dup = duplicateGraph(draft, { nodes: subgraph, roots: [templateId], document: draft }, { page: pageId })
      createdId = dup.roots[0]
      const placed = draft.nodes[createdId]
      if (placed) {
        delete placed.sketchTemplate
        if (section) {
          const page = draft.pages.find(item => item.id === pageId)!
          page.children.splice(page.children.indexOf(createdId), 1)
          draft.nodes[section].children.push(createdId)
          placed.transform = [1, 0, 0, 1, 0, 0]
          tileSketchSection(draft, section, [createdId])
        } else placed.transform = [1, 0, 0, 1, nextX, template.transform[5]]
      }
    })
    if (result.status === 'committed' && createdId) {
      activeEditor.select([createdId])
      activeEditor.set({ tool: 'select' })
      returnToCanvas()
    }
  }

  const openCreateColor = () => {
    const firstSelected = activeEditor && selectedColorTargetIds[0] ? activeEditor.state.doc.nodes[selectedColorTargetIds[0]] : undefined
    const solid = firstSelected?.fills.find(fill => fill.visible && fill.kind === 'solid' && /^#[0-9a-f]{6}$/i.test(fill.color))
    setColorValue(solid ? solid.color.toLowerCase() : '#007aff')
    setColorName('')
    setCreatingColor(open => !open)
  }

  const applyLabel = en ? 'Apply' : '应用'
  const insertLabel = tr('插入')

  return <section className="sketch-components-view" aria-label={tr('资源视图')} data-view-mode={viewMode}>
    <div className="sketch-components-bar">
      <div className="layer-tabs" role="tablist" aria-label={tr('资源视图')}>
        {sketchComponentCategories.map(([key, label, CategoryIcon], index) =>
          <button key={key} type="button" role="tab" id={`${id}-${key}`} aria-controls={`${id}-panel`}
            aria-selected={category === key} aria-pressed={category === key} tabIndex={category === key ? 0 : -1}
            aria-keyshortcuts={`Meta+${index + 1}`} onClick={() => onCategory(key)} onKeyDown={event => {
              if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
              const count = sketchComponentCategories.length
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 :
                event.key === 'ArrowRight' ? (index + 1) % count : event.key === 'ArrowLeft' ? (index + count - 1) % count : null
              if (next === null) return
              event.preventDefault()
              const target = sketchComponentCategories[next][0]
              onCategory(target)
              event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
            }}><CategoryIcon size={15} aria-hidden="true" />{label === '图层样式' && locale === 'en' ? 'Layer styles' : tr(label)}</button>)}
      </div>
      <div className="sketch-components-controls">
        {category === 'color' && activeEditor && (
          <button type="button" className="text-button" aria-expanded={creatingColor}
            aria-label={en ? 'New Color Variable' : '新建颜色变量'} onClick={openCreateColor}>
            <Plus size={14} aria-hidden="true" />{en ? 'New Color' : '新建颜色'}
          </button>
        )}
        <div className="sketch-components-view-toggle" role="group" aria-label={en ? 'View mode' : '视图模式'}>
          <button type="button" aria-label={en ? 'Grid view' : '网格视图'} aria-pressed={viewMode === 'grid'}
            onClick={() => setViewMode('grid')}><LayoutGrid size={14} aria-hidden="true" /></button>
          <button type="button" aria-label={en ? 'List view' : '列表视图'} aria-pressed={viewMode === 'list'}
            onClick={() => setViewMode('list')}><List size={14} aria-hidden="true" /></button>
        </div>
        <label className="layer-search">
          <Search size={14} aria-hidden="true" />
          <input ref={searchField} aria-label={tr('搜索组件')} placeholder={tr('搜索本地组件…')}
            value={query} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery('') }
            }} />
        </label>
      </div>
    </div>
    {category === 'color' && creatingColor && activeEditor && (
      <form className="sketch-color-variable-form" onSubmit={event => {
        event.preventDefault()
        const title = colorName.trim()
        const normalized = colorValue.trim()
        if (!title || !validColor(normalized) || !canMutate()) return
        const result = activeEditor.change('新建颜色变量', draft => {
          const system = (draft.designSystem ??= emptySystem())
          let collectionId = Object.keys(system.collections)[0]
          if (!collectionId) {
            collectionId = uid()
            system.collections[collectionId] = { name: en ? 'Colors' : '颜色', modes: ['Default'], defaultMode: 'Default' }
            system.activeModes[collectionId] = 'Default'
          }
          const mode = system.collections[collectionId].defaultMode || system.collections[collectionId].modes[0]
          system.variables[uid()] = {
            name: title,
            collection: collectionId,
            kind: 'color',
            values: { [mode]: normalized },
          }
          if (draft.schemaVersion < 4) draft.schemaVersion = 4
        })
        if (result.status === 'committed') {
          setCreatingColor(false)
          setColorName('')
        }
      }}>
        <input autoFocus aria-label={en ? 'Color variable name' : '颜色变量名称'} placeholder={en ? 'Swatch name' : '色板名称'}
          value={colorName} maxLength={120} onChange={event => setColorName(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setCreatingColor(false) } }} />
        <input aria-label={en ? 'Color hex value' : '颜色值'} value={colorValue} maxLength={64}
          onChange={event => setColorValue(event.target.value)} />
        <button type="submit" disabled={!colorName.trim() || !validColor(colorValue.trim())}>{en ? 'Save' : '保存'}</button>
      </form>
    )}
    <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${category}`}
      className={`sketch-components-list ${viewMode === 'grid' ? 'sketch-components-grid' : ''}`}>
      {visible.length ? <ul>
        {visible.map(item => <li key={item.id}>
          {item.color ? <span className="component-swatch" style={{ background: item.color }} /> : <Icon size={17} aria-hidden="true" />}
          <span><strong>{item.name}</strong>{item.detail && <small>{item.detail}</small>}</span>
          <span className="sketch-component-actions">
            {category === 'symbols' && (
              <button type="button" className="text-button" aria-label={`${insertLabel} ${item.name}`} onClick={() => {
                const beforeVersion = activeEditor?.state.version
                onInsert(item.id)
                if (activeEditor && activeEditor.state.version === beforeVersion) activeEditor.insertComponent(item.id)
              }}>{insertLabel}</button>
            )}
            {category === 'text' && activeEditor && (
              <>
                {selectedTextIds.length > 0 && (
                  <button type="button" className="text-button" aria-label={`${applyLabel} ${item.name}`}
                    onClick={() => applyTextStyle(item.id)}>{applyLabel}</button>
                )}
                <button type="button" className="text-button" aria-label={`${insertLabel} ${item.name}`}
                  onClick={() => insertTextStyle(item.id)}>{insertLabel}</button>
              </>
            )}
            {category === 'layer' && activeEditor && (
              <>
                {selectedStyleTargetIds.length > 0 && (
                  <button type="button" className="text-button" aria-label={`${applyLabel} ${item.name}`}
                    onClick={() => applyLayerStyle(item.id)}>{applyLabel}</button>
                )}
                <button type="button" className="text-button" aria-label={`${insertLabel} ${item.name}`}
                  onClick={() => insertLayerStyle(item.id)}>{insertLabel}</button>
              </>
            )}
            {category === 'color' && activeEditor && item.color && (
              <>
                {selectedColorTargetIds.length > 0 && (
                  <button type="button" className="text-button" aria-label={`${applyLabel} ${item.name}`}
                    onClick={() => applyOrInsertColor(item, false)}>{applyLabel}</button>
                )}
                <button type="button" className="text-button" aria-label={`${insertLabel} ${item.name}`}
                  onClick={() => applyOrInsertColor(item, true)}>{insertLabel}</button>
              </>
            )}
            {(category === 'frames' || category === 'graphics') && activeEditor && (
              <button type="button" className="text-button" aria-label={`${insertLabel} ${item.name}`}
                onClick={() => insertTemplate(item.id)}>{insertLabel}</button>
            )}
          </span>
        </li>)}
      </ul> : <p className="muted">{tr(needle ? '暂无匹配的组件' : '此类别暂无本地资源')}</p>}
    </div>
  </section>
}
