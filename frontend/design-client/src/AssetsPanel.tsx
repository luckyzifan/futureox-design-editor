import { memo, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { BookOpen, ChevronDown, ChevronRight, Folder, LayoutGrid, List, Search } from 'lucide-react'
import { ActionContextMenu } from './ActionContextMenu'
import { deferBlurForEditableContextMenu } from './EditableContextMenuHost'
import type { Editor } from './engine'
import { useEditorReadOnly } from './editor-selectors'
import { hasControlCharacters } from './shared/text'
import { componentSources, family } from './components'
import { dispatchEditorCommand } from './editor-commands'
import { usePropertyText } from './property-interface-messages'
import { useInterfacePreferences } from './interface-preference'
import { armComponentPlacement, cancelComponentPlacement } from './component-placement'
import { beginComponentDrag, endComponentDrag } from './component-drag'
import { componentPreviewShapes, type AssetPreviewShape } from './component-chrome'
import { activateTool } from './tool-activation'
import { hasPendingEdits } from './pending-edits'
import { installLibrary, type LibraryPackage } from './design-system'
import {
  sketchLibraryPackage, sketchLibraryRecords, subscribeSketchLibraryRegistry, type SketchLibraryRecord,
} from './sketch-library-registry'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import type { DesignDocument, DesignNode } from './model'

type AssetGroup = {
  key: string
  name: string
  kind: 'set' | 'folder'
  setId?: string
  items: DesignNode[]
}

type LibraryAssetItem = {
  id: string
  sourceNode: DesignNode
  doc: DesignDocument
  localId?: string
}

type LibraryAssetGroup = {
  id: string
  name: string
  version?: number
  items: LibraryAssetItem[]
  package?: LibraryPackage
  record?: SketchLibraryRecord
}

const EMPTY_LIBRARY_RECORDS: readonly SketchLibraryRecord[] = []
const packageCache = new WeakMap<SketchLibraryRecord, { digest: string; pkg?: LibraryPackage }>()

function cachedLibraryPackage(record: SketchLibraryRecord): LibraryPackage | undefined {
  const cached = packageCache.get(record)
  if (cached?.digest === record.digest) return cached.pkg
  const pkg = sketchLibraryPackage(record.id, record.digest)
  packageCache.set(record, { digest: record.digest, pkg })
  return pkg
}

function gradientLine(angle: number) {
  const radians = (angle * Math.PI) / 180
  const x = Math.cos(radians), y = Math.sin(radians)
  const half = (Math.abs(x) + Math.abs(y)) / 2
  return { x1: 0.5 - x * half, y1: 0.5 - y * half, x2: 0.5 + x * half, y2: 0.5 + y * half }
}

function matrixString(matrix: readonly number[]) {
  return `matrix(${matrix.join(' ')})`
}

function safePreviewImageHref(href: string | undefined): string | undefined {
  if (!href) return undefined
  return /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|svg\+xml)(?:;|,)/i.test(href) ? href : undefined
}

function PreviewGeometry({
  shape, fill, fillOpacity, stroke, strokeWidth, clipPath,
}: {
  shape: AssetPreviewShape
  fill?: string
  fillOpacity?: number
  stroke?: string
  strokeWidth?: number
  clipPath?: string
}) {
  if (shape.kind === 'ellipse') {
    return <ellipse cx={shape.width / 2} cy={shape.height / 2}
      rx={Math.max(shape.width, 0.01) / 2} ry={Math.max(shape.height, 0.01) / 2}
      fill={fill} fillOpacity={fillOpacity} stroke={stroke} strokeWidth={strokeWidth} clipPath={clipPath} />
  }
  if (shape.kind === 'path') {
    return <path d={shape.path ?? ''} fillRule={shape.fillRule}
      fill={fill} fillOpacity={fillOpacity} stroke={stroke} strokeWidth={strokeWidth} clipPath={clipPath} />
  }
  return <rect width={shape.width} height={shape.height} rx={shape.radius}
    fill={fill} fillOpacity={fillOpacity} stroke={stroke} strokeWidth={strokeWidth} clipPath={clipPath} />
}

const ComponentMiniPreview = memo(function ComponentMiniPreview({ doc, item }: { doc: DesignDocument; item: DesignNode }) {
  const shapes = useMemo(() => componentPreviewShapes(doc, item.id), [doc, item.id])
  const fills = useMemo(() => shapes.map(shape => shape.fill).filter(color => color !== 'none').join(' '), [shapes])
  const previewId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const hasImagePlaceholder = shapes.some(shape => shape.image && !safePreviewImageHref(shape.image.href))
  const placeholderId = `${previewId}-image-placeholder`
  const gradientId = (index: number) => `${previewId}-gradient-${index}`
  const clipId = (index: number) => `${previewId}-clip-${index}`
  const defs: ReactNode[] = []
  for (const [index, shape] of shapes.entries()) {
    if (shape.gradient) {
      const gradient = shape.gradient
      const id = gradientId(index)
      const stops = gradient.stops.map((stop, stopIndex) => (
        <stop key={stopIndex} offset={stop.offset} stopColor={stop.color} />
      ))
      if (gradient.kind === 'radial') {
        defs.push(<radialGradient key={id} id={id}
          gradientTransform={gradient.transform ? matrixString(gradient.transform) : undefined}>
          {stops}
        </radialGradient>)
      } else {
        const line = gradientLine(gradient.angle)
        defs.push(<linearGradient key={id} id={id}
          x1={gradient.transform ? 0 : line.x1} y1={gradient.transform ? 0 : line.y1}
          x2={gradient.transform ? 1 : line.x2} y2={gradient.transform ? 0 : line.y2}
          gradientTransform={gradient.transform ? matrixString(gradient.transform) : undefined}
          spreadMethod={gradient.spreadMethod && gradient.spreadMethod !== 'pad' ? gradient.spreadMethod : undefined}>
          {stops}
        </linearGradient>)
      }
    }
    if (shape.image) {
      defs.push(<clipPath key={clipId(index)} id={clipId(index)}>
        <PreviewGeometry shape={shape} fill="#ffffff" />
      </clipPath>)
    }
  }
  if (hasImagePlaceholder) {
    defs.push(<pattern key={placeholderId} id={placeholderId} patternUnits="userSpaceOnUse" width="8" height="8">
      <rect width="8" height="8" fill="#e5e7eb" />
      <path d="M-2 2 L2 -2 M0 8 L8 0 M6 10 L10 6" stroke="#9ca3af" strokeWidth="1" />
    </pattern>)
  }
  return (
    <span className="component-asset-preview" data-testid="component-asset-preview" data-preview-fills={fills}
      data-preview-kinds={shapes.map(shape => shape.kind).join(' ')} aria-hidden="true">
      <svg viewBox={`0 0 ${Math.max(item.width, 1)} ${Math.max(item.height, 1)}`} preserveAspectRatio="xMidYMid meet" focusable="false">
        {defs.length > 0 && <defs>{defs}</defs>}
        {shapes.map((shape, index) => {
          const fill = shape.gradient ? `url(#${gradientId(index)})` : shape.fill
          if (shape.kind === 'text') {
            const anchor = shape.textAnchor ?? 'start'
            const x = anchor === 'middle' ? shape.width / 2 : anchor === 'end' ? shape.width : 0
            return <g key={index} transform={`matrix(${shape.matrix.join(' ')})`}>
              <text x={x} y={Math.min(shape.height, shape.fontSize ?? 12) * 0.82}
                fontSize={shape.fontSize} fontWeight={shape.fontWeight} textAnchor={anchor}
                fill={fill} fillOpacity={shape.opacity} stroke={shape.stroke} strokeWidth={shape.strokeWidth}
                style={{ fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif' }}>{shape.text}</text>
            </g>
          }
          const imageHref = shape.image ? safePreviewImageHref(shape.image.href) : undefined
          return <g key={index} transform={`matrix(${shape.matrix.join(' ')})`}>
            {shape.image ? (imageHref ? <>
              <image href={imageHref} x={0} y={0} width={shape.width} height={shape.height}
                preserveAspectRatio={shape.image.fit === 'stretch' ? 'none' : shape.image.fit === 'contain' ? 'xMidYMid meet' : 'xMidYMid slice'}
                clipPath={`url(#${clipId(index)})`} opacity={shape.opacity} />
              {shape.stroke && <PreviewGeometry shape={shape} fill="none" stroke={shape.stroke} strokeWidth={shape.strokeWidth} />}
            </> : <PreviewGeometry shape={shape} fill={`url(#${placeholderId})`}
              fillOpacity={shape.opacity} stroke={shape.stroke} strokeWidth={shape.strokeWidth} />) : (
              <PreviewGeometry shape={shape} fill={fill} fillOpacity={shape.opacity}
                stroke={shape.stroke} strokeWidth={shape.strokeWidth} />
            )}
          </g>
        })}
      </svg>
    </span>
  )
})

export function AssetsPanel({ editor, onOpenLibraries }: { editor: Editor; onOpenLibraries?: () => void }) {
  const { tr } = usePropertyText()
  const { locale } = useInterfacePreferences()
  const [search, setSearch] = useState('')
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')
  const [collapsedSets, setCollapsedSets] = useState<Record<string, boolean>>({})
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const renameDraftRef = useRef('')
  renameDraftRef.current = renameDraft
  const renameComposingRef = useRef(false)
  const renameMenuBlurCleanup = useRef<(() => void) | null>(null)
  const cancelRenameMenuBlur = () => {
    renameMenuBlurCleanup.current?.()
    renameMenuBlurCleanup.current = null
  }
  useEffect(() => cancelRenameMenuBlur, [])
  const [menu, setMenu] = useState<{
    id: string; targetId: string; point: { x: number; y: number }; trigger: HTMLButtonElement
    document: string; page: string; session: number
  } | null>(null)
  const libraryRecords = useSyncExternalStore(
    subscribeSketchLibraryRegistry,
    sketchLibraryRecords,
    () => EMPTY_LIBRARY_RECORDS,
  )
  const doc = editor.state.doc
  const parents = useMemo(() => editor.parentMap(doc), [editor, doc])
  const protectedScope = useMemo(() => createProtectedNodeScope(doc, parents), [doc, parents])
  const readOnly = useEditorReadOnly(editor)
  const pageProtected = isProtectedPage(doc, editor.state.page)
  const cannotInsertOnPage = readOnly || pageProtected || editor.state.busy || editor.interactionActive
  const canCreateFromSelection = !cannotInsertOnPage && editor.state.selection.length > 0 &&
    editor.state.selection.every(id => !isEffectivelyLocked(doc, id, parents) && protectedNodeReason(doc, id, protectedScope) === null)
  const libraryOwnedIds = useMemo(() => {
    const owned = new Set<string>()
    for (const library of Object.values(doc.designSystem?.libraries ?? {})) {
      for (const id of library.componentIds) owned.add(id)
      for (const id of Object.values(library.nodeMap)) owned.add(id)
    }
    return owned
  }, [doc.designSystem?.libraries])
  const indexedSources = useMemo(() => {
    const sources = componentSources(doc).filter(node => !libraryOwnedIds.has(node.id))
    return sources.map(node => {
      const setNode = family(doc, node.id, parents)
      return {
        node,
        setNode,
        searchText: `${node.name} ${setNode?.name || ''}`.toLowerCase(),
      }
    })
  }, [doc, parents, libraryOwnedIds])
  const familyById = useMemo(
    () => new Map(indexedSources.map(entry => [entry.node.id, entry.setNode])),
    [indexedSources],
  )
  const libraryGroups = useMemo<LibraryAssetGroup[]>(() => {
    const installedById = new Map(
      Object.entries(doc.designSystem?.libraries ?? {}).map(([id, library]) => [id.toLowerCase(), { id, library }]),
    )
    const used = new Set<string>()
    const groups: LibraryAssetGroup[] = []
    for (const record of libraryRecords) {
      if (!record.enabled) continue
      const installed = installedById.get(record.id.toLowerCase())
      if (installed) used.add(installed.id.toLowerCase())
      const pkg = cachedLibraryPackage(record)
      if (!pkg && !installed) continue
      let items: LibraryAssetItem[]
      if (pkg) {
        items = componentSources(pkg.document).flatMap(sourceNode => {
          const localId = installed?.library.nodeMap[sourceNode.id]
          const localExists = !!localId && !!doc.nodes[localId]?.component
          return [{ id: sourceNode.id, sourceNode, doc: pkg.document, ...(localExists ? { localId } : {}) }]
        })
      } else if (installed) {
        const seen = new Set<string>()
        items = []
        for (const localId of Object.values(installed.library.nodeMap)) {
          const sourceNode = doc.nodes[localId]
          if (!sourceNode?.component || seen.has(localId)) continue
          seen.add(localId)
          items.push({ id: localId, sourceNode, doc, localId })
        }
      } else {
        items = []
      }
      if (!items.length) continue
      groups.push({
        id: record.id,
        name: record.name || pkg?.name || installed?.library.name || record.id,
        version: record.version,
        items,
        ...(pkg ? { package: pkg } : {}),
        record,
      })
    }
    for (const [id, library] of Object.entries(doc.designSystem?.libraries ?? {})) {
      if (used.has(id.toLowerCase())) continue
      const record = libraryRecords.find(item => item.id.toLowerCase() === id.toLowerCase())
      if (record && !record.enabled) continue
      const seen = new Set<string>()
      const items: LibraryAssetItem[] = []
      for (const localId of Object.values(library.nodeMap)) {
        const sourceNode = doc.nodes[localId]
        if (!sourceNode?.component || seen.has(localId)) continue
        seen.add(localId)
        items.push({ id: localId, sourceNode, doc, localId })
      }
      if (!items.length) continue
      groups.push({ id, name: library.name || id, version: library.version, items })
    }
    return groups.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  }, [doc, libraryRecords])
  const matchedLibraryGroups = useMemo(() => {
    const needle = search.toLowerCase()
    if (!needle) return libraryGroups
    return libraryGroups.flatMap(group => {
      if (group.name.toLowerCase().includes(needle)) return [group]
      const items = group.items.filter(item => item.sourceNode.name.toLowerCase().includes(needle))
      return items.length ? [{ ...group, items }] : []
    })
  }, [libraryGroups, search])
  const { setCards, folders, singles } = useMemo(() => {
    const needle = search.toLowerCase()
    const bySet = new Map<string, AssetGroup>()
    const folderBuckets = new Map<string, DesignNode[]>()
    const ungrouped: DesignNode[] = []
    for (const entry of indexedSources) {
      if (needle && !entry.searchText.includes(needle)) continue
      const { node: item, setNode } = entry
      if (setNode) {
        const key = `set:${setNode.id}`
        const existing = bySet.get(key)
        if (existing) existing.items.push(item)
        else bySet.set(key, { key, name: setNode.name, kind: 'set', setId: setNode.id, items: [item] })
        continue
      }
      const lastSlash = item.name.lastIndexOf('/')
      const folderPath = lastSlash > 0
        ? item.name.slice(0, lastSlash).split('/').map(s => s.trim()).filter(Boolean).join(' / ')
        : ''
      if (folderPath) {
        const bucket = folderBuckets.get(folderPath)
        if (bucket) bucket.push(item)
        else folderBuckets.set(folderPath, [item])
      } else {
        ungrouped.push(item)
      }
    }
    const folderGroups: AssetGroup[] = []
    for (const [folderPath, bucket] of folderBuckets) {
      if (bucket.length >= 2) folderGroups.push({ key: `folder:${folderPath}`, name: folderPath, kind: 'folder', items: bucket })
      else ungrouped.push(...bucket)
    }
    return { setCards: [...bySet.values()], folders: folderGroups, singles: ungrouped }
  }, [indexedSources, search])
  const currentMenu = menu && editor.sessionGeneration === menu.session &&
    doc.id === menu.document && editor.state.page === menu.page &&
    doc.nodes[menu.id]?.component && doc.nodes[menu.targetId] ? menu : null
  const openMenu = (id: string, trigger: HTMLButtonElement, x: number, y: number, targetId = id) => {
    cancelComponentPlacement(editor)
    setMenu({ id, targetId, trigger, point: { x, y }, document: doc.id, page: editor.state.page, session: editor.sessionGeneration })
  }
  const resolveLibraryComponentId = (group: LibraryAssetGroup, item: LibraryAssetItem): string | undefined => {
    const currentDoc = editor.state.doc
    if (editor.readOnly || isProtectedPage(currentDoc, editor.state.page) || editor.state.busy || editor.interactionActive) return undefined
    if (item.localId && currentDoc.nodes[item.localId]?.component) return item.localId
    const installed = Object.entries(currentDoc.designSystem?.libraries ?? {})
      .find(([id]) => id.toLowerCase() === group.id.toLowerCase())?.[1]
    const mapped = installed?.nodeMap[item.id]
    if (mapped && currentDoc.nodes[mapped]?.component) return mapped
    if (!group.package) return undefined
    const pkg = group.package
    const current = currentDoc.designSystem?.libraries[pkg.id] ?? installed
    if (current?.digest === pkg.digest) return undefined
    const release = current && current.version >= pkg.version ? { ...pkg, version: current.version + 1 } : pkg
    try {
      const result = editor.change('同步组件库', draft => {
        installLibrary(draft, release, /\.(fig|fd)$/i.test(group.record?.sourceName ?? ''))
      })
      if (result.status !== 'committed') return undefined
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      editor.notify(message, { key: 'sketchLibraryImportFailed', error: message })
      return undefined
    }
    const after = Object.entries(editor.state.doc.designSystem?.libraries ?? {})
      .find(([id]) => id.toLowerCase() === group.id.toLowerCase())?.[1]
    const localId = after?.nodeMap[item.id]
    return localId && editor.state.doc.nodes[localId]?.component ? localId : undefined
  }
  const place = async () => {
    setMenu(null)
    if (!currentMenu) return
    if (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page) || editor.state.busy || editor.interactionActive) return
    await activateTool(editor, 'select')
    const currentDoc = editor.state.doc
    if (editor.readOnly || isProtectedPage(currentDoc, editor.state.page) ||
        editor.state.busy || editor.interactionActive ||
        editor.sessionGeneration !== currentMenu.session || currentDoc.id !== currentMenu.document ||
        editor.state.page !== currentMenu.page || hasPendingEdits(editor)) return
    if (armComponentPlacement(editor, currentMenu.id)) {
      document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
      editor.notify(tr('点击画布放置组件实例，按 Esc 取消'))
    }
  }
  const reveal = () => {
    setMenu(null)
    if (!currentMenu) return
    // The command router leaves keyboard ownership with a focused menu.
    currentMenu.trigger.focus({ preventScroll: true })
    void dispatchEditorCommand(editor, 'jump-to-node', { nodeId: currentMenu.id })
  }
  const beginRenameAsset = () => {
    if (!currentMenu) return
    const currentDoc = editor.state.doc
    const target = currentDoc.nodes[currentMenu.targetId]
    setMenu(null)
    if (!target || editor.readOnly || isProtectedPage(currentDoc, editor.state.page) ||
        protectedNodeReason(currentDoc, target.id, createProtectedNodeScope(currentDoc)) !== null ||
        isEffectivelyLocked(currentDoc, target.id, editor.parentMap(currentDoc)) ||
        editor.state.busy || editor.interactionActive) return
    cancelRenameMenuBlur()
    renameComposingRef.current = false
    setRenamingId(target.id)
    setRenameDraft(target.name)
    renameDraftRef.current = target.name
  }
  const commitRenameAsset = (id: string, value?: string) => {
    cancelRenameMenuBlur()
    renameComposingRef.current = false
    const trimmed = (value ?? renameDraftRef.current).trim()
    setRenamingId(null)
    const currentDoc = editor.state.doc
    if (!trimmed || trimmed.length > 200 || hasControlCharacters(trimmed) || editor.readOnly ||
        isProtectedPage(currentDoc, editor.state.page) || editor.state.busy || editor.interactionActive) return
    const current = currentDoc.nodes[id]
    if (!current || protectedNodeReason(currentDoc, current.id, createProtectedNodeScope(currentDoc)) !== null ||
        isEffectivelyLocked(currentDoc, current.id, editor.parentMap(currentDoc)) || current.name === trimmed) return
    editor.change('重命名组件', draft => {
      const target = draft.nodes[id]
      const draftParents = allParents(draft)
      if (target && !isEffectivelyLocked(draft, target.id, draftParents) &&
          protectedNodeReason(draft, target.id, createProtectedNodeScope(draft, draftParents)) === null) target.name = trimmed
    })
  }
  const duplicateAsset = () => {
    if (!currentMenu) return
    const id = currentMenu.targetId
    const currentDoc = editor.state.doc
    const target = currentDoc.nodes[id]
    setMenu(null)
    if (!target || editor.readOnly || isProtectedPage(currentDoc, editor.state.page) ||
        protectedNodeReason(currentDoc, target.id, createProtectedNodeScope(currentDoc)) !== null ||
        isEffectivelyLocked(currentDoc, target.id, editor.parentMap(currentDoc)) ||
        editor.state.busy || editor.interactionActive) return
    const ownerPage = currentDoc.pages.find(p => {
      const stack = [...p.children]
      while (stack.length) {
        const cur = stack.pop()!
        if (cur === id) return true
        const n = currentDoc.nodes[cur]
        if (n?.children?.length) stack.push(...n.children)
      }
      return false
    })
    if (ownerPage && isProtectedPage(currentDoc, ownerPage.id)) return
    if (ownerPage && editor.state.page !== ownerPage.id) editor.switchPage(ownerPage.id)
    editor.select([id])
    editor.duplicate()
  }
  const deleteAsset = () => {
    if (!currentMenu) return
    const id = currentMenu.targetId
    const currentDoc = editor.state.doc
    const target = currentDoc.nodes[id]
    setMenu(null)
    if (!target || editor.readOnly || isProtectedPage(currentDoc, editor.state.page) ||
        protectedNodeReason(currentDoc, target.id, createProtectedNodeScope(currentDoc)) !== null ||
        isEffectivelyLocked(currentDoc, target.id, editor.parentMap(currentDoc)) ||
        editor.state.busy || editor.interactionActive) return
    editor.removeNodes([id], '删除组件')
  }
  const renderRenameForm = (id: string, item: DesignNode) => (
    <div key={id} className="component-asset component-asset-renaming" data-testid="asset-rename-form">
      <ComponentMiniPreview doc={doc} item={item} />
      <input
        type="text"
        autoFocus
        aria-label={locale === 'en' ? 'Rename component' : '重命名组件'}
        value={renameDraft}
        maxLength={200}
        onFocus={event => { cancelRenameMenuBlur(); event.currentTarget.select() }}
        onCompositionStart={() => { renameComposingRef.current = true }}
        onCompositionEnd={event => {
          renameComposingRef.current = false
          renameDraftRef.current = event.currentTarget.value
          setRenameDraft(event.currentTarget.value)
        }}
        onChange={event => {
          renameDraftRef.current = event.currentTarget.value
          setRenameDraft(event.currentTarget.value)
        }}
        onBlur={event => {
          const input = event.currentTarget
          const deferred = deferBlurForEditableContextMenu(event, () => commitRenameAsset(id, input.value))
          if (deferred) {
            cancelRenameMenuBlur()
            renameMenuBlurCleanup.current = deferred
            return
          }
          commitRenameAsset(id, input.value)
        }}
        onKeyDown={event => {
          event.stopPropagation()
          if (renameComposingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Enter') {
            event.preventDefault()
            commitRenameAsset(id)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            cancelRenameMenuBlur()
            setRenamingId(null)
          }
        }}
      />
    </div>
  )
  const renderCard = (n: DesignNode, groupedPrefix?: string) => {
    const shortName = groupedPrefix && n.name.startsWith(groupedPrefix)
      ? n.name.slice(groupedPrefix.length).replace(/^[\s/=-]+/, '') || n.name
      : n.name
    if (renamingId === n.id) {
      return renderRenameForm(n.id, n)
    }
    return (
    <button
      className="component-asset has-preview"
      draggable={!cannotInsertOnPage}
      key={n.id}
      aria-label={n.name}
      aria-haspopup="menu"
      onContextMenu={event => {
        event.preventDefault(); event.stopPropagation()
        const box = event.currentTarget.getBoundingClientRect()
        if (event.clientX || event.clientY) openMenu(n.id, event.currentTarget, event.clientX, event.clientY)
        else openMenu(n.id, event.currentTarget, box.left, box.bottom)
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (!(event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) return
        event.preventDefault(); event.stopPropagation()
        const box = event.currentTarget.getBoundingClientRect()
        openMenu(n.id, event.currentTarget, box.left, box.bottom)
      }}
      onDragStart={(e) => {
        if (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page) || editor.state.busy || editor.interactionActive) {
          e.preventDefault()
          return
        }
        beginComponentDrag(editor, n.id)
        e.dataTransfer.setData('application/x-forma-component', n.id)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onDragEnd={() => endComponentDrag()}
      onClick={() => {
        if (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page) || editor.state.busy || editor.interactionActive) return
        editor.insertComponent(n.id)
      }}
    >
      <ComponentMiniPreview doc={doc} item={n} />
      <span className="component-asset-meta">
        <strong title={n.name} data-component-icon="main"><span aria-hidden="true">❖</span> {shortName}</strong>
        <small title={familyById.get(n.id)?.name || tr('本地组件')}>
          {familyById.get(n.id)?.name || tr('本地组件')}
          {Object.keys(n.component!.variants).length
            ? ` · ${Object.values(n.component!.variants).join(' / ')}`
            : ''}
        </small>
      </span>
    </button>
    )
  }
  const renderLibraryCard = (group: LibraryAssetGroup, item: LibraryAssetItem) => (
    <button
      className="component-asset has-preview"
      draggable={!cannotInsertOnPage}
      key={`${group.id}:${item.id}`}
      aria-label={`${group.name} ${item.sourceNode.name}`}
      data-library-id={group.id}
      data-library-component-id={item.id}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation() }}
      onDragStart={event => {
        const componentId = resolveLibraryComponentId(group, item)
        if (!componentId || !event.dataTransfer) {
          event.preventDefault()
          return
        }
        endComponentDrag()
        beginComponentDrag(editor, componentId)
        event.dataTransfer.setData('application/x-forma-component', componentId)
        event.dataTransfer.effectAllowed = 'copy'
      }}
      onDragEnd={() => endComponentDrag()}
      onClick={() => {
        const componentId = resolveLibraryComponentId(group, item)
        if (componentId) editor.insertComponent(componentId)
      }}
    >
      <ComponentMiniPreview doc={item.doc} item={item.sourceNode} />
      <span className="component-asset-meta">
        <strong title={item.sourceNode.name} data-component-icon="main"><span aria-hidden="true">❖</span> {item.sourceNode.name}</strong>
        <small title={group.name}>{group.name}{group.version ? ` · v${group.version}` : ''}</small>
      </span>
    </button>
  )
  const localAssetCount = setCards.length + folders.length + singles.length
  const hasVisibleAssets = localAssetCount > 0 || matchedLibraryGroups.length > 0
  const createComponentFromSelection = () => {
    if (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page) || editor.state.busy || editor.interactionActive) return
    void dispatchEditorCommand(editor, 'create-component')
  }
  return (
    <div className="assets-panel">
      <div className="assets-search">
        <div className="assets-search-input-wrap">
          {onOpenLibraries && <Search size={14} className="assets-search-icon" aria-hidden="true" />}
          <input aria-label={tr('搜索组件')} placeholder={tr('搜索本地组件…')} value={search}
            onChange={event => setSearch(event.currentTarget.value)} />
        </div>
        <button type="button" className="icon-btn" data-testid="assets-view-toggle"
          aria-label={({ en: viewMode === 'grid' ? 'Switch to list view' : 'Switch to grid view', 'zh-CN': viewMode === 'grid' ? '切换列表视图' : '切换网格视图' })[locale]}
          aria-pressed={viewMode === 'list'}
          onClick={() => setViewMode(prev => prev === 'grid' ? 'list' : 'grid')}>
          {viewMode === 'grid' ? <List size={14} aria-hidden="true" /> : <LayoutGrid size={14} aria-hidden="true" />}
        </button>
        {onOpenLibraries && (
          <button
            type="button"
            className="icon-btn assets-libraries-icon-btn"
            data-testid="assets-libraries-button"
            aria-label={tr('资源库')}
            title={tr('资源库')}
            onClick={onOpenLibraries}
          >
            <BookOpen size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      {hasVisibleAssets && (
        <button
          type="button"
          className="text-button"
          disabled={!canCreateFromSelection}
          onClick={createComponentFromSelection}
        >
          {tr('◇ 从选择创建组件')}
        </button>
      )}
      {!onOpenLibraries && hasVisibleAssets && <p className="muted">{tr('点击插入，或拖入画布')}</p>}
      <div className={`assets-collection assets-view-${viewMode}`} data-assets-view={viewMode}>
      {matchedLibraryGroups.map(group => (
        <section key={`library:${group.id}`} className="component-library-group" data-testid="component-library-group" data-library-id={group.id}>
          <header className="component-library-header">
            <span className="component-library-title" title={group.name}>{group.name}</span>
            <span className="component-library-count">
              {locale === 'en' ? `${group.items.length}` : `${group.items.length} 个组件`}
            </span>
          </header>
          <div className="component-library-items">
            {group.items.map(item => renderLibraryCard(group, item))}
          </div>
        </section>
      ))}
      {setCards.map(group => {
        const representative = group.items[0]
        if (!representative) return null
        const setId = group.setId ?? representative.id
        const badgeText = ({ en: `${group.items.length} ${group.items.length === 1 ? 'variant' : 'variants'}`, 'zh-CN': `${group.items.length} 个变体` })[locale]
        return (
          <div key={group.key} className="component-set-group" data-testid="component-set-group" data-asset-kind="component-set">
            {renamingId === setId ? renderRenameForm(setId, representative) : <button
              type="button"
              className="component-asset has-preview"
              draggable={!cannotInsertOnPage}
              aria-label={group.name}
              aria-haspopup="menu"
              onContextMenu={event => {
                event.preventDefault()
                event.stopPropagation()
                const box = event.currentTarget.getBoundingClientRect()
                if (event.clientX || event.clientY) openMenu(representative.id, event.currentTarget, event.clientX, event.clientY, setId)
                else openMenu(representative.id, event.currentTarget, box.left, box.bottom, setId)
              }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (!(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return
                event.preventDefault()
                event.stopPropagation()
                const box = event.currentTarget.getBoundingClientRect()
                openMenu(representative.id, event.currentTarget, box.left, box.bottom, setId)
              }}
              onDragStart={e => {
                if (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page) || editor.state.busy || editor.interactionActive) {
                  e.preventDefault()
                  return
                }
                beginComponentDrag(editor, representative.id)
                e.dataTransfer.setData('application/x-forma-component', representative.id)
                e.dataTransfer.effectAllowed = 'copy'
              }}
              onDragEnd={() => endComponentDrag()}
              onClick={() => {
                if (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page) || editor.state.busy || editor.interactionActive) return
                editor.insertComponent(representative.id)
              }}
            >
              <ComponentMiniPreview doc={doc} item={representative} />
              <span className="component-asset-meta">
                <strong title={group.name} data-component-icon="main"><span aria-hidden="true">❖</span> {group.name}</strong>
                <span className="component-variant-badge" data-testid="component-variant-badge">{badgeText}</span>
              </span>
            </button>}
          </div>
        )
      })}
      {folders.map(group => {
        const expanded = !collapsedSets[group.key]
        const countText = ({ en: `${group.items.length}`, 'zh-CN': `${group.items.length} 个组件` })[locale]
        return (
          <div key={group.key} className="component-folder-group" data-testid="component-folder-group" data-asset-kind="folder">
            <button
              type="button"
              className="component-set-header"
              aria-expanded={expanded}
              onClick={() => setCollapsedSets(prev => ({ ...prev, [group.key]: !prev[group.key] }))}
            >
              {expanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
              <Folder size={13} aria-hidden="true" />
              <span className="component-set-title" title={group.name}>{group.name}</span>
              <span className="component-folder-count">{countText}</span>
            </button>
            {expanded && (
              <div className="component-set-variants">
                {group.items.map(item => {
                  const lastSlash = item.name.lastIndexOf('/')
                  const leafPrefix = lastSlash > 0 ? item.name.slice(0, lastSlash) : undefined
                  return renderCard(item, leafPrefix)
                })}
              </div>
            )}
          </div>
        )
      })}
      {singles.map(item => renderCard(item))}
      </div>
      {currentMenu && (() => {
        const assetNode = doc.nodes[currentMenu.targetId]
        const insertDisabled = readOnly || pageProtected || editor.state.busy || editor.interactionActive
        const assetLocked = insertDisabled || !assetNode ||
          isEffectivelyLocked(doc, assetNode.id, parents) ||
          protectedNodeReason(doc, assetNode.id, protectedScope) !== null
        return <ActionContextMenu className="asset-context-menu" point={currentMenu.point} returnFocus={currentMenu.trigger}
          label={tr('组件操作')} onClose={() => setMenu(null)}>
          <button type="button" role="menuitem" data-menu-command="insert-instance" disabled={insertDisabled} onClick={() => void place()}>{tr('插入实例')}</button>
          <button type="button" role="menuitem" data-menu-command="go-to-main-component" onClick={reveal}>{tr('查看主组件')}</button>
          <div role="separator" />
          <button type="button" role="menuitem" data-menu-command="rename-component" disabled={assetLocked} onClick={beginRenameAsset}>
            {locale === 'en' ? 'Rename' : '重命名'}
          </button>
          <button type="button" role="menuitem" data-menu-command="duplicate-component" disabled={assetLocked} onClick={duplicateAsset}>
            {locale === 'en' ? 'Duplicate' : '创建副本'}
          </button>
          <div role="separator" />
          <button type="button" role="menuitem" data-menu-command="delete-component" className="context-danger" disabled={assetLocked} onClick={deleteAsset}>
            {locale === 'en' ? 'Delete' : '删除'}
          </button>
        </ActionContextMenu>
      })()}
      {!hasVisibleAssets && <div className="assets-empty">
        <p className="muted">{tr('暂无匹配的组件')}</p>
        <div className="assets-empty-actions">
          <button type="button" disabled={!canCreateFromSelection} onClick={createComponentFromSelection}>
            {tr('◇ 从选择创建组件')}
          </button>
        </div>
      </div>}
    </div>
  )
}
