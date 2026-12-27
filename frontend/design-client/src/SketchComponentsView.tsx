import { LayoutGrid, LibraryBig, List, Plus, Search } from 'lucide-react'
import { ActionContextMenu } from './ActionContextMenu'
import { HostFileInput } from './HostFileInput'
import { reconcilePaintRowBindings } from './paint-row-clipboard'
import { useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { formatAriaKeyShortcuts, formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import { placeSketchTemplate } from './sketch-templates'
import { sketchComponentEntries, sketchSymbolItems } from './sketch-variants'
import { validColor } from './color'
import { ColorSwatchPicker } from './ColorInput'
import { AppSelect } from './AppSelect'
import { SketchAssetBrowser, type AssetCommandRef } from './SketchAssetBrowser'
import { assetDescription, type Asset as Item } from './sketch-assets'
import './sketch-assets.css'
import { createSketchSwatch } from './sketch-swatch'
import { emptySystem, variableValue } from './design-system'
import { cloneValue } from './draft'
import type { Editor } from './engine'
import { insertKeyboardPlacedNode, keyboardPlacedNode, keyboardPlacementPoint } from './keyboard-placement'
import { allParents, type ParentMap } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { node, paint, uid, type DesignDocument, type Effect, type Point } from './model'
import { PendingEditContext } from './pending-edit-context'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason, type ProtectedNodeScope } from './protected-node'
import { usePropertyText } from './property-interface-messages'
import { lookupDocumentEditor, rememberDocumentEditor } from './sketch-document-editor'
import { applyAssetTextStyle, type Typography } from './sketch-shared-style'
import { applySketchLayerStyle, captureLayerStyle } from './sketch-layer-style'
import { captureSharedContext, writeSharedStyleContext } from './sketch-shared-context'
import { applySketchTextStyle, captureTextStyle } from './sketch-text-style'
import { clearWholeTextRunColor } from './text'
import { importSketchLibraryFile } from './sketch-library-operations'
import { allSketchLibraries, sketchAssetOwner, sketchLibraryDisabledForDocument } from './sketch-library-external'
import { sketchLibraryRegistryRevision, subscribeSketchLibraryRegistry } from './sketch-library-registry'
import { translateProfessional } from './professional-dialog-messages'

function pageContainingNode(doc: DesignDocument, nodeId: string): string | undefined {
  for (const page of doc.pages) {
    const stack = [...page.children]
    while (stack.length) {
      const id = stack.pop()!
      if (id === nodeId) return page.id
      const node = doc.nodes[id]
      if (node) for (const child of node.children) stack.push(child)
    }
  }
  return doc.pages[0]?.id
}

import { sketchComponentCategories, type SketchComponentCategory, type SketchComponentsViewMode } from './sketch-component-categories'
export { sketchComponentCategories, type SketchComponentCategory, type SketchComponentsViewMode }

const noopSubscribe = () => () => {}

export type SketchComponentsSourceFilter = 'all' | 'document' | string

function libraryOwnerForItem(doc: DesignDocument, category: SketchComponentCategory, id: string): { id: string; name: string } | null {
  return sketchAssetOwner(doc, category, id) ?? null
}

function itemsFor(doc: DesignDocument, category: SketchComponentCategory, sourceFilter: SketchComponentsSourceFilter = 'all', parents: ParentMap = allParents(doc)): Item[] {
  const system = doc.designSystem
  const libraryEntries = Object.entries(system?.libraries ?? {})
  let componentOwners: Map<string, { id: string; name: string }> | undefined
  if (category === 'symbols' || category === 'frames' || category === 'graphics') {
    componentOwners = new Map()
    for (const [libId, library] of libraryEntries) {
      const owner = { id: libId, name: library.name || libId }
      for (const component of library.componentIds) if (!componentOwners.has(component)) componentOwners.set(component, owner)
      for (const component of Object.values(library.nodeMap)) if (!componentOwners.has(component)) componentOwners.set(component, owner)
    }
  }
  const matchesSource = (id: string) => {
    const owner = componentOwners ? componentOwners.get(id) ?? libraryOwnerForItem(doc, category, id) : libraryOwnerForItem(doc, category, id)
    if (owner && sketchLibraryDisabledForDocument(doc, owner.id)) return { ok: false, owner }
    if (sourceFilter === 'all') return { ok: true, owner }
    if (sourceFilter === 'document') return { ok: !owner, owner }
    return { ok: owner?.id.toLowerCase() === sourceFilter.toLowerCase(), owner }
  }
  if (category === 'text' || category === 'layer') {
    const kind = category === 'text' ? 'text' : 'paint'
    return Object.entries(system?.styles ?? {}).flatMap(([id, style]) => {
      if (!(style.kind === kind || (category === 'layer' && style.kind === 'effect'))) return []
      const { ok, owner } = matchesSource(id)
      if (!ok) return []
      return [{ id, name: style.name, ...(owner ? { detail: owner.name } : {}) }]
    })
  }
  if (category === 'color') {
    if (!system) return []
    return Object.entries(system.variables).flatMap(([id, variable]) => {
      if (variable.kind !== 'color') return []
      const { ok, owner } = matchesSource(id)
      if (!ok) return []
      let color: unknown
      try { color = variableValue(system, id) } catch { /* The name is still available. */ }
      const detail = [typeof color === 'string' ? color : '', owner?.name ?? ''].filter(Boolean).join(' · ') || undefined
      return [{ id, name: variable.name, color: typeof color === 'string' ? color : undefined, detail }]
    })
  }
  if (category === 'symbols') {
    const localItems = sketchSymbolItems(doc, parents)
    const localIds = new Set(localItems.map(item => item.id))
    const foreignItems = sketchComponentEntries(doc, undefined, parents).flatMap(item => {
      if (localIds.has(item.id)) return []
      const node = doc.nodes[item.id]
      if (!node?.component || node.instanceOrigin) return []
      return [{ id: item.id, name: item.name, detail: Object.values(node.component.variants).join(' / ') }]
    })
    return [...localItems, ...foreignItems].flatMap(item => {
      const { ok, owner } = matchesSource(item.id)
      if (!ok) return []
      const detail = [item.detail ?? '', owner?.name ?? ''].filter(Boolean).join(' · ') || undefined
      return [{ ...item, ...(detail !== undefined ? { detail } : {}) }]
    })
  }
  return Object.values(doc.nodes).flatMap(node => {
    if (node.instanceOrigin) return []
    if (!node.sketchTemplate || (category === 'graphics') !== !!node.graphic) return []
    const { ok, owner } = matchesSource(node.id)
    if (!ok) return []
    const size = `${node.width} × ${node.height}`
    return [{ id: node.id, name: node.name, detail: owner ? `${size} · ${owner.name}` : size }]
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

function symbolCount(doc: DesignDocument) {
  let count = 0
  for (const node of Object.values(doc.nodes)) if (node.component && !node.instanceOrigin) count++
  return count
}

export function SketchComponentsView({ document: sourceDocument, editor: propEditor, category, onCategory, viewMode: controlledViewMode, onViewMode, searchField, onInsert, onInsertMany, onReturnToCanvas, onManageLibraries, commandRef, initialAssetId }: {
  commandRef?: AssetCommandRef
  document: DesignDocument
  editor?: Editor
  category: SketchComponentCategory
  onCategory: (category: SketchComponentCategory) => void
  viewMode?: SketchComponentsViewMode
  onViewMode?: (mode: SketchComponentsViewMode) => void
  searchField: RefObject<HTMLInputElement | null>
  onInsert: (id: string) => void
  onInsertMany?: (ids: string[]) => void
  initialAssetId?: string
  onReturnToCanvas?: () => void
  onManageLibraries?: () => void
}) {
  const { tr, locale } = usePropertyText()
  const en = locale === 'en'
  const contextEditor = useContext(PendingEditContext)
  const activeEditor = propEditor ?? contextEditor ?? lookupDocumentEditor(sourceDocument)
  const panel = useSyncExternalStore(activeEditor ? activeEditor.subscribe : noopSubscribe, () => activeEditor ? activeEditor.panelSnapshot() : null)
  if (activeEditor) rememberDocumentEditor(activeEditor)
  const authored = activeEditor ? activeEditor.authoredDocument : sourceDocument
  const live = panel?.doc && panel.doc !== authored ? panel.doc : undefined
  const document = useMemo(() => live && symbolCount(live) > symbolCount(authored) ? live : authored, [authored, live])

  const id = useId()
  const [query, setQuery] = useState('')
  const [sourceFilter, setSourceFilter] = useState<SketchComponentsSourceFilter>('all')
  const [internalViewMode, setInternalViewMode] = useState<SketchComponentsViewMode>('grid')
  const viewMode = controlledViewMode ?? internalViewMode
  const setViewMode = (next: SketchComponentsViewMode) => {
    setInternalViewMode(next)
    onViewMode?.(next)
  }
  const [creatingColor, setCreatingColor] = useState(false)
  const [colorName, setColorName] = useState('')
  const [colorValue, setColorValue] = useState('#007aff')
  const colorFormRef = useRef<HTMLFormElement>(null)
  const newColorButtonRef = useRef<HTMLButtonElement>(null)
  const [creatingAsset, setCreatingAsset] = useState(false)
  const [assetName, setAssetName] = useState('')
  const assetFormRef = useRef<HTMLFormElement>(null)
  const newAssetButtonRef = useRef<HTMLButtonElement>(null)
  const [handoffNotice, setHandoffNotice] = useState('')
  const libraryFileRef = useRef<HTMLInputElement>(null)
  const libraryMenuButtonRef = useRef<HTMLButtonElement>(null)
  const [libraryMenu, setLibraryMenu] = useState<{ x: number; y: number }>()
  const [libraryBusy, setLibraryBusy] = useState(false)

  useEffect(() => {
    if (!creatingColor && !creatingAsset) return
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (!target) return
      if (colorFormRef.current?.contains(target) || newColorButtonRef.current?.contains(target)) return
      if (assetFormRef.current?.contains(target) || newAssetButtonRef.current?.contains(target)) return
      if (target.closest('.property-color-popover')) return
      setCreatingColor(false)
      setCreatingAsset(false)
    }
    globalThis.document.addEventListener('pointerdown', dismiss, true)
    return () => globalThis.document.removeEventListener('pointerdown', dismiss, true)
  }, [creatingColor, creatingAsset])

  const libraryRevision = useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const libraries = useMemo(() => allSketchLibraries(document)
    .filter(library => !sketchLibraryDisabledForDocument(document, library.id))
    .map(library => ({ id: library.id, name: library.name })), [document, libraryRevision])
  const effectiveSource = sourceFilter === 'all' || sourceFilter === 'document' || libraries.some(lib => lib.id.toLowerCase() === sourceFilter.toLowerCase())
    ? sourceFilter : 'all'
  const items = useMemo(() => {
    const parents = allParents(document)
    return itemsFor(document, category, effectiveSource, parents).map(item => ({...item, keywords:assetDescription(document,category,item.id,parents)}))
  }, [document, category, effectiveSource, libraryRevision])
  const needle = query.trim().toLocaleLowerCase()
  const active = sketchComponentCategories.find(([key]) => key === category)!
  const Icon = active[2]

  const activeDoc = activeEditor?.state.doc
  const activePage = activeEditor?.state.page ?? ''
  const editorReadOnly = !!activeEditor?.readOnly
  const activePageProtected = !!activeDoc && isProtectedPage(activeDoc, activePage)
  const editorBusy = !!activeEditor && (activeEditor.state.busy || activeEditor.interactionActive)
  const isNodeBlocked = (doc: DesignDocument, nodeId: string, parents: ParentMap, scope: ProtectedNodeScope) =>
    isEffectivelyLocked(doc, nodeId, parents) || protectedNodeReason(doc, nodeId, scope) !== null
  const canMutate = () =>
    !!activeEditor && !activeEditor.readOnly && !activeEditor.state.busy && !activeEditor.interactionActive && commitPendingEdits(activeEditor)
  const canMutateCanvas = () =>
    canMutate() && !!activeEditor && !isProtectedPage(activeEditor.state.doc, activeEditor.state.page)
  const returnToCanvas = () => {
    onReturnToCanvas?.()
  }

  useEffect(() => {
    if (editorReadOnly) {
      setCreatingColor(false)
      setCreatingAsset(false)
    }
  }, [editorReadOnly])

  const selectedIds = activeEditor?.state.selection ?? []
  const activeParents = activeEditor && activeDoc ? activeEditor.parentMap(activeDoc) : undefined
  const activeProtectedScope = activeDoc && activeParents ? createProtectedNodeScope(activeDoc, activeParents) : undefined
  const selectionBlocked = editorReadOnly || activePageProtected ||
    !!(activeDoc && activeParents && activeProtectedScope &&
      selectedIds.some(nodeId => isNodeBlocked(activeDoc, nodeId, activeParents, activeProtectedScope)))
  const selectedTextIds = activeEditor && !selectionBlocked && activeDoc
    ? selectedIds.filter(nodeId => activeDoc.nodes[nodeId]?.kind === 'text')
    : []
  const selectedStyleTargetIds = activeEditor && !selectionBlocked && activeDoc
    ? selectedIds.filter(nodeId => {
        const target = activeDoc.nodes[nodeId]
        return !!target && target.kind !== 'slice' && !target.instance && !target.instanceOrigin
      })
    : []
  const selectedColorTargetIds = activeEditor && !selectionBlocked && activeDoc
    ? selectedIds.filter(nodeId => {
        const target = activeDoc.nodes[nodeId]
        return !!target && target.kind !== 'slice'
      })
    : []

  const applyTextStyle = (styleId: string) => {
    if (!activeEditor || !selectedTextIds.length || !canMutateCanvas()) return
    const result = activeEditor.change(en ? 'Apply text style' : '应用文字样式', draft => {
      if (isProtectedPage(draft, activeEditor.state.page)) return
      const draftParents = allParents(draft)
      const draftScope = createProtectedNodeScope(draft, draftParents)
      if (selectedIds.some(targetId => isNodeBlocked(draft, targetId, draftParents, draftScope))) return
      const style = draft.designSystem?.styles[styleId]
      if (style?.kind !== 'text') return
      for (const targetId of selectedTextIds) {
        const node = draft.nodes[targetId]
        if (!node || node.kind !== 'text' || isNodeBlocked(draft, targetId, draftParents, draftScope)) continue
        applySketchTextStyle(draft, node, styleId, style)
      }
      if (draft.schemaVersion < 4) draft.schemaVersion = 4
    })
    if (result.status === 'committed' || result.status === 'unchanged') returnToCanvas()
  }

  const insertTextStyle = (styleId: string) => {
    if (!activeEditor || !canMutateCanvas()) return
    const point = placementPoint(activeEditor)
    const layer = keyboardPlacedNode('text', point, activeEditor.state.snapPixels)
    const result = activeEditor.change(en ? 'Insert text style' : '置入文字样式', draft => {
      if (isProtectedPage(draft, activeEditor.state.page)) return
      const style = draft.designSystem?.styles[styleId]
      if (style?.kind !== 'text') return
      layer.name = style.name
      layer.text = style.name
      applyAssetTextStyle(draft, layer, styleId, style.value as Typography)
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
    if (!activeEditor || !selectedStyleTargetIds.length || !canMutateCanvas()) return
    const result = activeEditor.change(en ? 'Apply shared style' : '应用共享样式', draft => {
      if (isProtectedPage(draft, activeEditor.state.page)) return
      const draftParents = allParents(draft)
      const draftScope = createProtectedNodeScope(draft, draftParents)
      if (selectedIds.some(targetId => isNodeBlocked(draft, targetId, draftParents, draftScope))) return
      const style = draft.designSystem?.styles[styleId]
      if (!style || (style.kind !== 'paint' && style.kind !== 'effect')) return
      for (const targetId of selectedStyleTargetIds) {
        const node = draft.nodes[targetId]
        if (!node || isNodeBlocked(draft, targetId, draftParents, draftScope) || node.instance || node.instanceOrigin) continue
        if (style.kind === 'paint') applySketchLayerStyle(node, styleId, style, draft)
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
    if (!activeEditor || !canMutateCanvas()) return
    const point = placementPoint(activeEditor)
    const layer = keyboardPlacedNode('rectangle', point, activeEditor.state.snapPixels)
    const result = activeEditor.change(en ? 'Insert layer style' : '置入图层样式', draft => {
      if (isProtectedPage(draft, activeEditor.state.page)) return
      const style = draft.designSystem?.styles[styleId]
      if (!style || (style.kind !== 'paint' && style.kind !== 'effect')) return
      layer.name = style.name
      if (style.kind === 'paint') applySketchLayerStyle(layer, styleId, style, draft)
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
    if (!activeEditor || !item.color || !validColor(item.color,!!document.colorManagement) || !canMutateCanvas()) return
    const swatchColor = item.color
    if (!forceInsert && selectedColorTargetIds.length > 0) {
      activeEditor.updateProperties(selectedColorTargetIds, (node, draft) => {
        if (isProtectedPage(draft, activeEditor.state.page)) return
        const draftParents = allParents(draft)
        const draftScope = createProtectedNodeScope(draft, draftParents)
        if (selectedIds.some(targetId => isNodeBlocked(draft, targetId, draftParents, draftScope))) return
        if (node.kind === 'slice' || isNodeBlocked(draft, node.id, draftParents, draftScope)) return
        if (node.fills.length) {
          node.fills[0] = { ...node.fills[0], kind: 'solid', color: swatchColor, visible: true }
          reconcilePaintRowBindings(node, 'fills', 0)
        } else {
          node.fills = [paint(swatchColor)]
        }
        node.bindings = {...node.bindings, 'fills.0.color':item.id}
        clearWholeTextRunColor(node)
      }, en ? 'Apply color variable' : '应用颜色变量')
      returnToCanvas()
      return
    }
    const point = placementPoint(activeEditor)
    const layer = keyboardPlacedNode('rectangle', point, activeEditor.state.snapPixels)
    layer.name = item.name
    layer.fills = [paint(swatchColor)]
    layer.bindings = {'fills.0.color':item.id}
    const result = activeEditor.change(en ? 'Insert color swatch' : '置入颜色色板', draft => {
      if (isProtectedPage(draft, activeEditor.state.page)) return
      insertKeyboardPlacedNode(draft, activeEditor.state.page, layer)
    }, [layer.id])
    if (result.status === 'committed') {
      activeEditor.set({ tool: 'select' })
      returnToCanvas()
    }
  }

  const insertTemplate = (templateId:string) => {
    if (activeEditor && canMutateCanvas() && placeSketchTemplate(activeEditor,templateId)) returnToCanvas()
  }

  const openCreateColor = () => {
    if (editorReadOnly || editorBusy) return
    const firstSelected = activeEditor && selectedColorTargetIds[0] ? activeEditor.state.doc.nodes[selectedColorTargetIds[0]] : undefined
    const solid = firstSelected?.fills.find(fill => fill.visible && fill.kind === 'solid' && /^#[0-9a-f]{6}$/i.test(fill.color))
    setColorValue(solid ? solid.color.toLowerCase() : '#007aff')
    setColorName('')
    setCreatingAsset(false)
    setCreatingColor(open => !open)
  }

  const assetCreateLabel = category === 'text' ? (en ? 'New Text Style' : '新建文字样式')
    : category === 'layer' ? (en ? 'New Layer Style' : '新建图层样式')
      : category === 'frames' ? (en ? 'New Frame Template' : '新建画框模板')
        : category === 'graphics' ? (en ? 'New Graphic Template' : '新建图形模板')
          : undefined
  const canCreateNamedAsset = category === 'text' || category === 'layer' || category === 'frames' || category === 'graphics'
  const assetCreationBlocked = editorReadOnly || editorBusy || activePageProtected
  const openCreateAsset = () => {
    if (!canCreateNamedAsset || assetCreationBlocked) return
    setCreatingColor(false)
    setAssetName('')
    setCreatingAsset(open => !open)
  }
  const createNamedAsset = (title: string, creatingEditor: Editor): string | null => {
    if (!title || creatingEditor.readOnly || isProtectedPage(creatingEditor.state.doc, creatingEditor.state.page) || !canMutate()) return null
    const id = uid()
    const label = en ? 'Create asset' : '新建资源'
    const result = creatingEditor.change(label, draft => {
      if (isProtectedPage(draft, creatingEditor.state.page)) return
      const system = (draft.designSystem ??= emptySystem())
      if (category === 'text') {
        const sample = node('text', 0, 0, 160, 24)
        sample.name = title
        sample.text = 'Aa'
        sample.fontSize = 16
        sample.fills = [paint('#000000')]
        system.styles[id] = captureTextStyle(sample, title)
        draft.schemaVersion = Math.max(4, draft.schemaVersion) as DesignDocument['schemaVersion']
      } else if (category === 'layer') {
        const sample = node('rectangle', 0, 0, 80, 80)
        sample.name = title
        sample.fills = [paint('#000000')]
        system.styles[id] = captureLayerStyle(sample, title)
        writeSharedStyleContext(draft, id, captureSharedContext(sample))
        draft.schemaVersion = Math.max(12, draft.schemaVersion) as DesignDocument['schemaVersion']
      } else if (category === 'frames' || category === 'graphics') {
        const point = placementPoint(creatingEditor)
        const layer = node('frame', point.x, point.y, category === 'graphics' ? 64 : 375, category === 'graphics' ? 64 : 667)
        layer.name = title
        if (category === 'graphics') layer.graphic = true
        layer.sketchTemplate = true
        insertKeyboardPlacedNode(draft, creatingEditor.state.page, layer)
        draft.schemaVersion = Math.max(32, draft.schemaVersion) as DesignDocument['schemaVersion']
      }
    })
    if (result.status !== 'committed') return null
    return id
  }

  const applyLabel = en ? 'Apply' : '应用'
  const insertLabel = tr('插入')
  const insertBlocked = !!activeEditor && (editorReadOnly || activePageProtected || editorBusy)
  const insert = (item:Item) => {
    if (insertBlocked) return
    if (category==='symbols') onInsert(item.id)
    else if (category==='text') insertTextStyle(item.id)
    else if (category==='layer') insertLayerStyle(item.id)
    else if (category==='color') applyOrInsertColor(item,true)
    else insertTemplate(item.id)
  }
  const apply = category==='text' && selectedTextIds.length ? (item:Item)=>applyTextStyle(item.id)
    : category==='layer' && selectedStyleTargetIds.length ? (item:Item)=>applyLayerStyle(item.id)
    : category==='color' && selectedColorTargetIds.length ? (item:Item)=>applyOrInsertColor(item)
    : undefined

  return <section className="sketch-components-view" aria-label={tr('资源视图')} data-view-mode={viewMode}>
    <div className="sketch-components-bar">
      <div className="layer-tabs" role="tablist" aria-label={tr('资源视图')}>
        {sketchComponentCategories.map(([key, label, CategoryIcon], index) => {
          const platform = shortcutPlatform()
          const combo = `Mod+${index + 1}`
          return <button key={key} type="button" role="tab" id={`${id}-${key}`} aria-controls={`${id}-panel`}
            aria-selected={category === key} aria-pressed={category === key} tabIndex={category === key ? 0 : -1}
            title={`${tr(label)} · ${formatShortcutCombo(combo, platform)}`} aria-keyshortcuts={formatAriaKeyShortcuts(combo, platform)} onClick={() => onCategory(key)} onKeyDown={event => {
              if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
              const count = sketchComponentCategories.length
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 :
                event.key === 'ArrowRight' ? (index + 1) % count : event.key === 'ArrowLeft' ? (index + count - 1) % count : null
              if (next === null) return
              event.preventDefault()
              const target = sketchComponentCategories[next][0]
              onCategory(target)
              event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
            }}><CategoryIcon size={19} aria-hidden="true" /><span>{label === '图层样式' && locale === 'en' ? 'Layer styles' : label === '组件' && locale === 'en' ? 'Components' : tr(label)}</span></button>
        })}
      </div>
      <div className="sketch-components-controls">
        <HostFileInput ref={libraryFileRef} hidden accept=".sketch,.fdlib,.fig,.fd"
          aria-label={tr('选择组件库文件')} data-testid="sketch-assets-library-input"
          onFiles={async files => {
            const file = files[0]
            if (!file || !activeEditor || activeEditor.readOnly) return
            setLibraryBusy(true)
            try {
              const result = await importSketchLibraryFile(activeEditor, file, locale)
              setHandoffNotice(translateProfessional(result.updated ? '组件库已更新' : '组件库已导入', locale))
            } catch (reason) {
              setHandoffNotice(translateProfessional(reason instanceof Error ? reason.message : String(reason), locale))
            } finally {
              setLibraryBusy(false)
            }
          }} />
        <button
          ref={libraryMenuButtonRef}
          type="button"
          className="sketch-components-library-menu"
          data-testid="sketch-components-library-menu"
          title={en ? 'Library actions' : '组件库操作'}
          aria-label={en ? 'Library actions' : '组件库操作'}
          aria-haspopup="menu"
          aria-expanded={!!libraryMenu}
          onClick={event => {
            if (libraryMenu) {
              setLibraryMenu(undefined)
              return
            }
            const rect = event.currentTarget.getBoundingClientRect()
            setLibraryMenu({ x: rect.left, y: rect.bottom + 4 })
          }}
        >
          <LibraryBig size={16} aria-hidden="true" />
        </button>
        {libraryMenu && (
          <ActionContextMenu
            label={en ? 'Library actions' : '组件库操作'}
            point={libraryMenu}
            returnFocus={libraryMenuButtonRef.current}
            onClose={() => setLibraryMenu(undefined)}
          >
            <button
              type="button"
              role="menuitem"
              className="sketch-components-library-import"
              data-menu-command="import-library"
              disabled={!activeEditor || editorReadOnly || libraryBusy}
              aria-label={tr('导入组件库…')}
              onClick={() => {
                setLibraryMenu(undefined)
                if (!editorReadOnly) libraryFileRef.current?.click()
              }}
            >
              {tr('导入组件库…')}
            </button>
            <button
              type="button"
              role="menuitem"
              className="sketch-components-library-manage"
              data-menu-command="manage-libraries"
              aria-label={tr('管理组件库…')}
              onClick={() => {
                setLibraryMenu(undefined)
                onManageLibraries?.()
              }}
            >
              {tr('管理组件库…')}
            </button>
          </ActionContextMenu>
        )}
        {category === 'color' && activeEditor && (
          <button ref={newColorButtonRef} type="button" className="asset-new" disabled={editorReadOnly || editorBusy}
            title={en ? 'New Color Variable' : '新建颜色变量'} aria-expanded={creatingColor}
            aria-label={en ? 'New Color Variable' : '新建颜色变量'} onClick={openCreateColor}>
            <Plus size={19} aria-hidden="true" />
          </button>
        )}
        {canCreateNamedAsset && activeEditor && assetCreateLabel && (
          <button ref={newAssetButtonRef} type="button" className="asset-new" disabled={assetCreationBlocked}
            title={assetCreateLabel}
            aria-expanded={creatingAsset} aria-label={assetCreateLabel} data-testid="sketch-asset-new" onClick={openCreateAsset}>
            <Plus size={19} aria-hidden="true" />
          </button>
        )}
        <label className="asset-size" title={en ? 'Thumbnail size' : '缩略图大小'}>
          {viewMode==='grid' ? <LayoutGrid size={17} aria-hidden="true"/> : <List size={17} aria-hidden="true"/>}<span aria-hidden="true">⌄</span>
          <AppSelect<SketchComponentsViewMode>
            ariaLabel={en ? 'Thumbnail size' : '缩略图大小'}
            triggerTestId="sketch-components-size"
            menuTestId="sketch-components-size-menu"
            minMenuWidth={140}
            value={viewMode}
            options={[
              { value: 'list', label: en ? 'Compact' : '紧凑' },
              { value: 'grid', label: en ? 'Regular' : '标准' },
            ]}
            onChange={next => setViewMode(next)}
          />
        </label>
        <label className="layer-search" data-has-query={query ? 'true' : undefined}>
          <Search size={14} aria-hidden="true" />
          <input ref={searchField} className="sketch-component-search" aria-label={tr('搜索组件')} placeholder={tr('搜索本地组件…')}
            value={query} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery('') }
            }} />
        </label>
      </div>
    </div>
    {category === 'color' && creatingColor && activeEditor && (
      <form ref={colorFormRef} className="sketch-color-variable-form" onSubmit={event => {
        event.preventDefault()
        const title = colorName.trim()
        const normalized = colorValue.trim()
        if (!title || !validColor(normalized,!!document.colorManagement) || !canMutate()) return
        const result = activeEditor.change(en ? 'New color variable' : '新建颜色变量', draft => {
          createSketchSwatch(draft,title,normalized)
        })
        if (result.status === 'committed') {
          setCreatingColor(false)
          setColorName('')
        }
      }}>
        <input autoFocus aria-label={en ? 'Color variable name' : '颜色变量名称'} placeholder={en ? 'Swatch name' : '色板名称'}
          value={colorName} maxLength={120} onChange={event => setColorName(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setCreatingColor(false) } }} />
        <ColorSwatchPicker
          label={en ? 'Swatch color' : '色板颜色'}
          value={validColor(colorValue.trim(), !!document.colorManagement) ? colorValue.trim() : '#000000'}
          onChange={next => setColorValue(next)}
        />
        <input aria-label={en ? 'Color hex value' : '颜色值'} value={colorValue} maxLength={64}
          onChange={event => setColorValue(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setCreatingColor(false) } }} />
        <button type="submit" disabled={!colorName.trim() || !validColor(colorValue.trim(),!!document.colorManagement)}>{en ? 'Save' : '保存'}</button>
      </form>
    )}
    {creatingAsset && canCreateNamedAsset && activeEditor && assetCreateLabel && (
      <form ref={assetFormRef} className="sketch-color-variable-form" data-testid="sketch-asset-create-form" onSubmit={event => {
        event.preventDefault()
        const title = assetName.trim()
        if (!title) return
        if (createNamedAsset(title, activeEditor)) {
          setCreatingAsset(false)
          setAssetName('')
        }
      }}>
        <input autoFocus aria-label={assetCreateLabel} placeholder={assetCreateLabel}
          value={assetName} maxLength={200} onChange={event => setAssetName(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setCreatingAsset(false) } }} />
        <button type="submit" disabled={!assetName.trim() || !canMutate()}>{en ? 'Save' : '保存'}</button>
      </form>
    )}
    {handoffNotice && <p className="muted" role="status" style={{ padding: '4px 12px', margin: 0 }}>{handoffNotice}</p>}
    <SketchAssetBrowser key={document.id+':'+category} id={id} doc={document} items={items}
      editor={activeEditor ?? undefined} commandRef={commandRef} category={category} en={en}
      initialAssetId={initialAssetId} viewMode={viewMode}
      sourceFilter={libraries.length > 0 ? (
        <label className="asset-source-filter" title={en ? 'Component source' : '资源来源'}>
          <AppSelect<SketchComponentsSourceFilter>
            ariaLabel={en ? 'Component source' : '资源来源'}
            triggerTestId="sketch-components-source"
            menuTestId="sketch-components-source-menu"
            minMenuWidth={160}
            value={effectiveSource}
            options={[
              { value: 'all', label: en ? 'All Libraries' : '全部资源库' },
              { value: 'document', label: en ? 'Current Document' : '当前文档' },
              ...libraries.map(lib => ({ value: lib.id, label: lib.name })),
            ]}
            onChange={next => setSourceFilter(next)}
          />
        </label>
      ) : undefined}
      title={category === 'layer' && en ? 'Layer styles' : category === 'symbols' && en ? 'Components' : tr(active[1])} needle={needle}
      empty={tr(needle ? '暂无匹配的组件' : '此类别暂无本地资源')} icon={<Icon size={17}/>}
      returnToCanvas={returnToCanvas} insert={insert}
      insertMany={items => {
        if (insertBlocked) return
        if (category === 'symbols') {
          const ids = items.map(item => item.id)
          if (onInsertMany) onInsertMany(ids)
          else for (const id of ids) onInsert(id)
          return
        }
        for (const item of items) insert(item)
      }}
      actions={item=>
        <span className="sketch-component-actions">
          {category === 'symbols' && <button type="button" aria-label={(en ? 'Copy HTML ' : '复制 HTML ') + item.name}
            onClick={() => void (async () => {
              try {
                const { copyDesignHtml } = await import('./html-handoff')
                await copyDesignHtml(document, { pageId: pageContainingNode(document, item.id), nodeIds: [item.id] })
                setHandoffNotice(en ? `Copied HTML for ${item.name}` : `已复制组件「${item.name}」的 HTML + CSS`)
              } catch (error) {
                setHandoffNotice(error instanceof Error ? error.message : String(error))
              }
            })()}>HTML</button>}
          {apply && <button type="button" aria-label={applyLabel+' '+item.name}
            onClick={()=>apply(item)}>{applyLabel}</button>}
          {(activeEditor || category==='symbols') && <button type="button" disabled={insertBlocked}
            aria-label={insertLabel+' '+item.name}
            onClick={()=>insert(item)}>{insertLabel}</button>}
        </span>
      } />
  </section>
}
