import { ColorSwatchPicker } from './ColorInput'
import { variantActionLabels } from './variant-action-labels'
import { SketchLibraryActions } from './SketchLibraryActions'
import { HostFileInput } from './HostFileInput'
import { cloneValue } from './draft'
import { readSharedStyleContext } from './sketch-shared-context'
import { readSharedStyleFade } from './sketch-shared-fade'
import { SketchSourceOverrideSettings } from './SketchSourceOverrideSettings'
import { sketchSourceDisabledFieldIndex, sketchSourcePropertyFilter } from './sketch-source-overrides'
import { ChevronDown, ChevronRight, Database, ImagePlus, Orbit, RotateCcw } from 'lucide-react'
import { DraftInput } from './DraftInput'
import { AppSelect } from './AppSelect'
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Editor } from './engine'
import type { DesignDocument, DesignNode, ComponentProperty, Paint } from './model'
import { container, defaultPatternTile, defaultTextStyle, paint } from './model'
import { imageData, RASTER_MIME_ACCEPT } from './image-import'
import { definitionOwner, instanceOwner, instanceDescendantSource, family, effectiveComponentProperties, instanceHasChanges, bindLayerToComponentProperty, editInstanceOverride, instanceOverrideFields, pushInstanceChanges, removeComponentProperty, switchVariant as switchComponentVariant } from './components'
import { isExternalLibraryComponent } from './component-push-detach'
import { dormantVariantSet, renameSketchVariantAxis, setSketchVariantValue, setVariantAxisOrder, sketchComponentEntries, variantMembers, variantOwner, variantAxisOrder, sketchVariantChoices, toggleVariantValues } from './sketch-variants'
import { SketchVariantEditor } from './SketchVariantEditor'
import { VariantPropertyButton } from './SketchVariantProperty'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { embeddedRasterUri } from './raster-assets'
import { usePropertyText } from './property-interface-messages'
import { dispatchEditorCommand } from './editor-commands'
import { renameVariantAxisBindingPaths } from './variant-binding-paths'
import { syncVariantNameFromProperties, validVariantAxisName, validVariantValue } from './variant-names'
import { VariantVariableBinding } from './VariantVariableBinding'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { readSketchSmartLayoutDirection, smartLayoutDirections } from './SketchSmartLayoutEditor'
import { effectivePrototypeInteractions } from './prototype'
import { isSketchHotspot } from './sketch-hotspot'
import { sketchFrameTargets } from './sketch-prototype-actions'
import { sketchAssetOwner, sketchLibraryDisabledForDocument, sketchSymbolDisabled } from './sketch-library-external'
import { sketchLibraryRegistryRevision, subscribeSketchLibraryRegistry } from './sketch-library-registry'
import { SketchDataDialog } from './SketchDataDialog'
import { SketchAssetPreview } from './SketchAssetPreview'
import { requestSketchSelectionReplacement } from './sketch-replace-selection'

/** Sketch Stack containers keep their children's bounds when swapping a
 * nested component, independent of the global Preserve dimensions preference. */
function inSketchStack(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>): boolean {
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, unknown> }> | undefined
  for (let parentId = parents.get(id), depth = 0; parentId && depth < 128; parentId = parents.get(parentId), depth++) {
    const parent = doc.nodes[parentId]
    if (!parent) break
    if (parent.bindings?.sketchStack === 'true' || metadata?.[parentId]?.bindings?.sketchStack === 'true') return true
    if (parent.instance || parent.instanceOrigin) break
  }
  return false
}

function collectSubtreeDescendants(doc: DesignDocument, rootId: string): DesignNode[] {
  const result: DesignNode[] = []
  const visited = new Set<string>([rootId])
  const visit = (parentId: string) => {
    const parent = doc.nodes[parentId]
    if (!parent) return
    for (const childId of parent.children) {
      if (visited.has(childId)) continue
      visited.add(childId)
      const child = doc.nodes[childId]
      if (!child) continue
      result.push(child)
      visit(childId)
    }
  }
  visit(rootId)
  return result
}

/** Materialized descendants of a nested instance carry paths prefixed by that
 * instance's origin key. Component metadata keys stay relative to the source. */
function relativeInstanceLayerKey(instance: DesignNode, layer: DesignNode): string {
  const key = layer.instanceOrigin?.key ?? layer.componentKey ?? layer.id
  const prefix = instance.instanceOrigin?.key
  if (prefix && layer.instanceOrigin?.owner === instance.instanceOrigin?.owner && key.startsWith(prefix + '/'))
    return key.slice(prefix.length + 1)
  return key
}

function isValidDocumentationUri(uri: string): boolean {
  const trimmed = uri.trim()
  return trimmed.length > 0 && trimmed.length <= 2048 && !/[\u0000-\u001f\u007f]/.test(trimmed) &&
    (trimmed.startsWith('https://') || trimmed.startsWith('http://'))
}
function ValueInput({
  label,
  kind,
  value,
  onChange,
  components,
  preferredValues,
  locale,
  disabled = false,
}: {
  label: string
  kind: ComponentProperty['kind']
  value: string | boolean
  onChange: (value: string | boolean) => void
  components: DesignNode[]
  preferredValues?: string[]
  locale?: 'zh-CN' | 'en'
  disabled?: boolean
}) {
  if (kind === 'boolean')
    return (
      <label className="check-row">
        <input
          aria-label={label}
          type="checkbox"
          checked={value === true}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        {label}
      </label>
    )
  if (kind === 'instance-swap') {
    const preferredSet = new Set(preferredValues ?? [])
    const preferred = preferredSet.size ? components.filter(c => preferredSet.has(c.id)) : []
    const others = preferred.length ? components.filter(c => !preferredSet.has(c.id)) : []
    const swapLabel = { en: { preferred: 'Preferred', all: 'All components' }, 'zh-CN': { preferred: '首选组件', all: '全部组件' } }[locale ?? 'zh-CN']
    const options = preferred.length > 0
      ? [
          ...preferred.map(c => ({ value: c.id, label: c.name, group: swapLabel.preferred })),
          ...others.map(c => ({ value: c.id, label: c.name, group: swapLabel.all })),
        ]
      : components.map(c => ({ value: c.id, label: c.name }))
    return (
      <label className="labeled-select">
        {label}
        <AppSelect
          ariaLabel={label}
          value={String(value)}
          disabled={disabled}
          minMenuWidth={180}
          options={options}
          onChange={next => onChange(next)}
        />
      </label>
    )
  }
  return (
    <label className="component-text">
      {label}
      <DraftInput aria-label={label} value={String(value)} disabled={disabled} onCommit={onChange} />
    </label>
  )
}

/** Image-source override control: show a thumbnail and readable label instead of
 * the raw data URI, with a file picker to replace the instance image (#3431). */
function SketchImageSourceOverride({
  editor,
  doc,
  child,
  fillIndex,
  image,
  disabled,
  en,
  tr,
  canClear,
  onClear,
}: {
  editor: Editor
  doc: DesignDocument
  child: DesignNode
  fillIndex: number
  image: string | undefined
  disabled: boolean
  en: boolean
  tr: (source: string) => string
  canClear: boolean
  onClear: () => void
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const replace = async (picked: File | undefined) => {
    const fill = fillIndex >= 0 ? child.fills[fillIndex] : undefined
    if (!picked || busy || disabled || fillIndex < 0) return
    const session = editor.sessionGeneration
    const page = editor.state.page
    const stillCurrent = () => {
      const current = editor.state.doc
      return fileInput.current !== null && editor.sessionGeneration === session && editor.state.page === page &&
        current.nodes[child.id]?.fills[fillIndex] === fill &&
        !isEffectivelyLocked(current, child.id, editor.parentMap(current))
    }
    setBusy(true)
    setError('')
    try {
      const maxPixels = doc.colorManagement ? 8_388_608 : 16_777_216
      const admitted = await imageData(picked, maxPixels, doc.colorManagement)
      if (!stillCurrent()) return
      editor.updateProperties([child.id], node => {
        const targetFill: Paint | undefined = node.fills[fillIndex]
        if (!targetFill) return
        targetFill.kind = 'image'
        targetFill.image = admitted.data
        targetFill.visible = true
        if (!targetFill.fit) targetFill.fit = 'cover'
      }, '覆盖实例图片')
    } catch (err) {
      if (!stillCurrent()) return
      const detail = err instanceof Error ? err.message : String(err)
      setError(detail)
      editor.notify(detail)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="component-text sketch-override-image-source"
      onDragOver={event => {
        if (disabled || busy || fillIndex < 0) return
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={event => {
        if (disabled || busy || fillIndex < 0) return
        event.preventDefault()
        event.stopPropagation()
        const picked = Array.from(event.dataTransfer?.files ?? [])[0]
        if (picked) void replace(picked)
      }}>
      <span>{en ? `${child.name} image` : `${child.name} 图片源`}</span>
      <div className="sketch-image-source-control">
        {image ? (
          <img
            className="sketch-image-source-preview"
            data-testid={`sketch-image-override-preview-${child.id}`}
            src={embeddedRasterUri(doc, image) ?? image}
            alt={tr('图片预览')}
            draggable={false}
          />
        ) : (
          <span className="sketch-image-source-preview sketch-image-source-empty" data-testid={`sketch-image-override-preview-${child.id}`}>
            <ImagePlus size={14} />
          </span>
        )}
        <span className="sketch-image-source-name">{image ? tr('图片') : tr('无图片')}</span>
        <button
          type="button"
          className="text-button"
          data-testid={`sketch-image-override-replace-${child.id}`}
          aria-label={en ? `Replace image ${child.name}` : `替换图片 ${child.name}`}
          disabled={disabled || busy || fillIndex < 0}
          onClick={() => fileInput.current?.click()}
        >
          <ImagePlus size={12} aria-hidden="true" />
          {tr('替换图片')}
        </button>
        {canClear && (
          <button
            type="button"
            className="text-button"
            data-testid={`sketch-image-override-clear-${child.id}`}
            aria-label={en ? `Clear image override ${child.name}` : `清除图片覆盖 ${child.name}`}
            disabled={disabled || busy}
            onClick={onClear}
          >
            {en ? 'Clear' : '清除'}
          </button>
        )}
      </div>
      {error && <p role="alert" className="sketch-image-source-error">{error}</p>}
      <HostFileInput
        ref={fileInput}
        accept={RASTER_MIME_ACCEPT}
        hidden
        data-testid={`sketch-image-override-input-${child.id}`}
        aria-label={en ? `Choose replacement image ${child.name}` : `选择替换图片 ${child.name}`}
        disabled={disabled || busy}
        onFiles={files => {
          const picked = files[0]
          void replace(picked)
        }}
      />
    </div>
  )
}

function SketchSymbolOverridesSection({
  editor,
  doc,
  instance,
  source,
  locale,
  preserveSize,
  locked,
  focusId,
}: {
  editor: Editor
  doc: DesignDocument
  instance: DesignNode
  source: DesignNode
  locale: 'zh-CN' | 'en'
  preserveSize: boolean
  locked: boolean
  focusId?: string
}) {
  const en = locale === 'en'
  const { tr } = usePropertyText()
  const libraryRevision = useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const disabledKeys = new Set(source.component?.disabledOverrides ?? [])
  const overrideState = useMemo(() => {
    const fieldIndex = sketchSourceDisabledFieldIndex(doc, source)
    const parents = editor.parentMap(doc)
    const entries = sketchComponentEntries(doc, undefined, parents)
      .filter(entry => !sketchSymbolDisabled(doc, entry.id))
    const familyEntry = new Map<string, number>()
    entries.forEach((entry, index) => {
      const owner = variantOwner(doc, entry.id, parents)
      if (owner?.componentSet) familyEntry.set(owner.id, index)
    })
    const catalogCache = new Map<string, typeof entries>()
    const catalogFor = (current: string) => {
      const cached = catalogCache.get(current)
      if (cached) return cached
      let result = entries
      const node = doc.nodes[current]
      if (node?.component && !node.instanceOrigin) {
        const owner = variantOwner(doc, current, parents)
        const index = owner?.componentSet ? familyEntry.get(owner.id) : undefined
        if (index !== undefined && entries[index]?.id !== current)
          result = entries.map((entry, at) => at === index ? { ...entry, id: current } : entry)
      }
      catalogCache.set(current, result)
      return result
    }
    return { fieldIndex, catalogFor }
  }, [doc, editor, source.id, libraryRevision])
  const inventory = overrideState.fieldIndex.inventory
  const hasAnyOverride = instanceHasChanges(doc, instance.id)
  if (inventory && inventory.rows.length > 0 && inventory.rows.every(row => !row.enabled) && !hasAnyOverride) {
    return null
  }
  const sourceByChild = new Map<string, DesignNode | undefined>()
  const disabledByChild = new Map<string, Set<string>>()
  const sourceForChild = (child: DesignNode) => {
    if (!sourceByChild.has(child.id)) sourceByChild.set(child.id, instanceDescendantSource(doc, child.id))
    return sourceByChild.get(child.id)
  }
  const disabledForChild = (child: DesignNode): Set<string> => {
    const cached = disabledByChild.get(child.id)
    if (cached) return cached
    const sourceNode = sourceForChild(child)
    const disabled = sourceNode
      ? overrideState.fieldIndex.all ?? overrideState.fieldIndex.bySourceNode.get(sourceNode.id) ?? new Set<string>()
      : new Set<string>()
    disabledByChild.set(child.id, disabled)
    return disabled
  }
  const allDescendants = collectSubtreeDescendants(doc, instance.id)
  const focusedIds = focusId && doc.nodes[focusId]
    ? new Set([focusId, ...collectSubtreeDescendants(doc, focusId).map(child => child.id)])
    : undefined
  const descendants = allDescendants.filter(child => {
    if (focusedIds && !focusedIds.has(child.id)) return false
    return !disabledKeys.has(relativeInstanceLayerKey(instance, child))
  })
  const styles = Object.entries(doc.designSystem?.styles ?? {})
  const layerStyles = styles.filter(([, s]) => s.kind === 'paint')
  const textStyles = styles.filter(([, s]) => s.kind === 'text')
  const colorVariables = Object.entries(doc.designSystem?.variables ?? {}).filter(([, v]) => v.kind === 'color')
  const hasHotspotFlow = (child: DesignNode) => {
    const sourceChild = sourceForChild(child)
    if (!sourceChild) return false
    return isSketchHotspot(doc, sourceChild) || !!doc.prototype?.interactions?.[sourceChild.id]?.some(event =>
      event.actions.some(action => action.kind === 'navigate' || action.kind === 'overlay' || action.kind === 'back'))
  }
  const overridable = descendants.filter(child => {
    const dis = disabledForChild(child)
    const allowText = child.kind === 'text' && !dis.has('stringValue')
    const allowSymbol = !!child.instance && !dis.has('symbolID')
    const allowImage = !dis.has('image') && (child.fills.some(f => f.kind === 'image') || (child.kind !== 'text' && !child.instance && child.fills.length > 0))
    const allowTextStyle = child.kind === 'text' && textStyles.length > 0 && !dis.has('textStyle')
    const allowLayerStyle = child.kind !== 'text' && !child.instance && (child.styleRefs?.fills !== undefined || layerStyles.length > 0) && !dis.has('layerStyle')
    const allowColorVar = colorVariables.length > 0 && child.fills.length > 0 && !dis.has('fillColor') && !dis.has('tintColor')
    const allowTint = !dis.has('tintColor') && (child.fills.length > 0 || !!child.instance || child.kind === 'frame' || child.kind === 'group')
    const allowHotspot = hasHotspotFlow(child) && !dis.has('flowDestination')
    return allowText || allowSymbol || allowImage || allowTextStyle || allowLayerStyle || allowColorVar || allowTint || allowHotspot
  })
  const overrideObject = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : undefined
  const sameOverrideMap = (a: Record<string, unknown>, b: Record<string, unknown>) => {
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length &&
      keys.every(key => Object.hasOwn(b, key) && JSON.stringify(a[key]) === JSON.stringify(b[key]))
  }
  const writeOverrideMap = (
    fields: Record<string, unknown>,
    key: 'styleRefs' | 'bindings',
    source: Record<string, unknown>,
    next: Record<string, unknown>,
  ) => {
    if (sameOverrideMap(next, source)) delete fields[key]
    else fields[key] = next
  }
  const editOverride = (childId: string, label: string, fn: (fields: Record<string, unknown>) => void) => {
    if (locked || editor.readOnly) return
    editor.change(label, draft => editInstanceOverride(draft, childId, fn))
  }
  const updateOverrideMapEntry = (
    fields: Record<string, unknown>,
    key: 'styleRefs' | 'bindings',
    source: Record<string, unknown>,
    path: string,
    value: string,
  ) => {
    const existing = overrideObject(fields[key])
    const next = existing ?? { ...source }
    if (value) next[path] = value
    else if (source[path] !== undefined) next[path] = source[path]
    else delete next[path]
    writeOverrideMap(fields, key, source, next)
  }
  const clearStyleBindings = (
    fields: Record<string, unknown>,
    sourceBindings: Record<string, unknown>,
    match: (path: string) => boolean,
  ) => {
    const existing = overrideObject(fields.bindings)
    const next = existing ?? { ...sourceBindings }
    let matched = false
    for (const path of Object.keys(next)) {
      if (!match(path)) continue
      delete next[path]
      matched = true
    }
    if (!existing && !matched) return
    writeOverrideMap(fields, 'bindings', sourceBindings, next)
  }
  const restoreStyleBindings = (
    fields: Record<string, unknown>,
    sourceBindings: Record<string, unknown>,
    match: (path: string) => boolean,
  ) => {
    const existing = overrideObject(fields.bindings)
    if (!existing) return
    for (const [path, value] of Object.entries(sourceBindings)) {
      if (!match(path)) continue
      if (existing[path] === undefined) existing[path] = value
    }
    writeOverrideMap(fields, 'bindings', sourceBindings, existing)
  }
  const textStyleBindingPaths = (path: string) => path === 'fontSize' || path.startsWith('textStyle.')
  const layerStyleBindingPaths = (path: string) =>
    path.startsWith('fills.') || path.startsWith('strokes.') || path.startsWith('effects.')
  if (!overridable.length && !hasAnyOverride) return null
  return <SketchOverridesList
    editor={editor}
    doc={doc}
    instance={instance}
    source={source}
    en={en}
    tr={tr}
    locked={locked}
    overridable={overridable}
    disabledForChild={disabledForChild}
    sourceForChild={sourceForChild}
    textStyles={textStyles}
    layerStyles={layerStyles}
    colorVariables={colorVariables}
    overrideState={overrideState}
    hasHotspotFlow={hasHotspotFlow}
    hasAnyOverride={hasAnyOverride}
    preserveSize={preserveSize}
    {...{ editOverride, updateOverrideMapEntry, clearStyleBindings, restoreStyleBindings, overrideObject, textStyleBindingPaths, layerStyleBindingPaths }}
  />
}

type OverrideGroup = 'components' | 'text' | 'textAttributes' | 'layerStyles' | 'images' | 'colors'

function SketchOverridesList({
  editor, doc, instance, en, tr, locked, overridable, disabledForChild, sourceForChild,
  textStyles, layerStyles, colorVariables, overrideState, hasHotspotFlow, hasAnyOverride,
  preserveSize, editOverride, updateOverrideMapEntry, clearStyleBindings, restoreStyleBindings,
  overrideObject, textStyleBindingPaths, layerStyleBindingPaths,
}: {
  editor: Editor
  doc: DesignDocument
  instance: DesignNode
  source: DesignNode
  en: boolean
  tr: (source: string) => string
  locked: boolean
  overridable: DesignNode[]
  disabledForChild: (child: DesignNode) => Set<string>
  sourceForChild: (child: DesignNode) => DesignNode | undefined
  textStyles: [string, { name: string }][]
  layerStyles: [string, { name: string }][]
  colorVariables: [string, { name: string }][]
  overrideState: { catalogFor: (current: string) => { id: string; name: string }[] }
  hasHotspotFlow: (child: DesignNode) => boolean
  hasAnyOverride: boolean
  preserveSize: boolean
  editOverride: (childId: string, label: string, fn: (fields: Record<string, unknown>) => void) => void
  updateOverrideMapEntry: (fields: Record<string, unknown>, key: 'styleRefs' | 'bindings',
    source: Record<string, unknown>, path: string, value: string) => void
  clearStyleBindings: (fields: Record<string, unknown>, sourceBindings: Record<string, unknown>,
    match: (path: string) => boolean) => void
  restoreStyleBindings: (fields: Record<string, unknown>, sourceBindings: Record<string, unknown>,
    match: (path: string) => boolean) => void
  overrideObject: (value: unknown) => Record<string, unknown> | undefined
  textStyleBindingPaths: (path: string) => boolean
  layerStyleBindingPaths: (path: string) => boolean
}) {
  const [resetPreview, setResetPreview] = useState<string>()
  const [dataOverrideChild, setDataOverrideChild] = useState<string | null>(null)
  const dataOverrideButton = (child: DesignNode) => <button
    type="button"
    className="text-button sketch-override-data"
    data-testid={`sketch-override-data-${child.id}`}
    aria-label={en ? `Data override ${child.name}` : `填充覆盖数据 ${child.name}`}
    title={en ? 'Populate this override from a data source' : '从数据源填充此覆盖项'}
    disabled={locked}
    onClick={() => { if (!locked) setDataOverrideChild(child.id) }}
  ><Database size={12} aria-hidden="true" />{en ? 'Data' : '数据'}</button>
  const groupOrder: OverrideGroup[] = ['components', 'text', 'textAttributes', 'layerStyles', 'images', 'colors']
  const titles: Record<OverrideGroup, [string, string]> = {
    components: ['组件与热区', 'Components & Hotspots'],
    text: ['文字与文字样式', 'Text & Text Styles'],
    textAttributes: ['文字属性', 'Text Attributes'],
    layerStyles: ['图层样式', 'Layer Styles'],
    images: ['图像', 'Images'],
    colors: ['颜色', 'Colors'],
  }
  const grouped = new Map<OverrideGroup, ReactNode[]>()
  const add = (group: OverrideGroup, node: ReactNode) => {
    const list = grouped.get(group) ?? []
    grouped.set(group, list)
    list.push(node)
  }
  const clearHover = (childId: string) => {
    setResetPreview(undefined)
    if (editor.state.sketchColorHover?.length === 1 && editor.state.sketchColorHover[0] === childId)
      editor.set({ sketchColorHover: undefined })
  }
  const textAttrControls = (child: DesignNode, sourceChild: DesignNode | undefined, dis: Set<string>) => {
    if (child.kind !== 'text' || dis.has('textStyle')) return null
    const styleBase = { ...defaultTextStyle(), ...(child.textStyle ?? {}) }
    const weight = styleBase.weight ?? 400
    const weightChoices = [...new Set([300, 400, 500, 600, 700, 800, 900, weight])].sort((a, b) => a - b)
    const align = styleBase.align ?? 'start'
    const updateStyle = (label: string, mutate: (style: Record<string, unknown>) => void) => {
      if (locked) return
      editOverride(child.id, label, fields => {
        const sourceStyle = { ...defaultTextStyle(), ...(sourceChild?.textStyle ?? {}) }
        const existing = fields.textStyle && typeof fields.textStyle === 'object' && !Array.isArray(fields.textStyle)
          ? fields.textStyle as Record<string, unknown> : {}
        const next: Record<string, unknown> = { ...sourceStyle, ...existing }
        mutate(next)
        fields.textStyle = next
      })
    }
    return <>
      <label className="labeled-select">
        <span>{en ? `${child.name} weight` : `${child.name} 字重`}</span>
        <AppSelect
          ariaLabel={en ? `Text weight override ${child.name}` : `文字字重覆盖 ${child.name}`}
          value={String(weight)}
          disabled={locked}
          options={weightChoices.map(value => ({ value: String(value), label: String(value) }))}
          onChange={next => updateStyle('覆盖实例文字字重', style => { style.weight = Number(next) })}
        />
      </label>
      <label className="component-text">
        <span>{en ? `${child.name} size` : `${child.name} 字号`}</span>
        <DraftInput
          editor={editor}
          value={String(Number.isFinite(child.fontSize) ? child.fontSize : 16)}
          disabled={locked}
          aria-label={en ? `Text size override ${child.name}` : `文字字号覆盖 ${child.name}`}
          data-testid={`sketch-override-font-size-${child.id}`}
          normalize={input => input.trim()}
          validate={input => Number.isFinite(Number(input)) && Number(input) > 0 && Number(input) <= 10000}
          revertOnInvalid
          onCommit={next => {
            if (locked) return
            const size = Number(next)
            if (!Number.isFinite(size) || size <= 0) return
            const sourceBindings = overrideObject(sourceChild?.bindings) ?? {}
            editOverride(child.id, '覆盖实例文字字号', fields => {
              fields.fontSize = size
              clearStyleBindings(fields, sourceBindings, path => path === 'fontSize')
            })
          }}
        />
      </label>
      <label className="labeled-select">
        <span>{en ? `${child.name} alignment` : `${child.name} 对齐`}</span>
        <AppSelect
          ariaLabel={en ? `Text alignment override ${child.name}` : `文字对齐覆盖 ${child.name}`}
          value={align}
          disabled={locked}
          options={[
            { value: 'start', label: en ? 'Left' : '左对齐' },
            { value: 'center', label: en ? 'Center' : '居中' },
            { value: 'end', label: en ? 'Right' : '右对齐' },
            { value: 'justify', label: en ? 'Justify' : '两端对齐' },
          ]}
          onChange={next => updateStyle('覆盖实例文字对齐', style => { style.align = next })}
        />
      </label>
    </>
  }
  for (const child of overridable) {
    const dis = disabledForChild(child)
    const sourceChild = sourceForChild(child)
    const parts: Partial<Record<OverrideGroup, ReactNode[]>> = {}
    const push = (group: OverrideGroup, node: ReactNode) => {
      (parts[group] ??= []).push(node)
    }
    if (child.kind === 'text' && !dis.has('stringValue')) push('text', (
      <div className="sketch-override-text-row" key="text">
        <label className="component-text">
          <span>{child.name}</span>
          <DraftInput
            aria-label={en ? `Text override ${child.name}` : `文本覆盖 ${child.name}`}
            value={child.text}
            disabled={locked}
            onCommit={next => { if (!locked) editor.setSketchTextOverride(child.id, next) }}
          />
        </label>
        <button
          type="button"
          className="text-button"
          data-testid={`sketch-blank-text-${child.id}`}
          aria-label={en ? `Set blank text ${child.name}` : `设为显式空文本 ${child.name}`}
          title={en ? 'Set explicit empty text (instead of resetting to source)' : '设为显式空文本（不回退主组件源文字）'}
          disabled={locked}
          onClick={() => { if (!locked) editor.setSketchTextOverride(child.id, '', { explicitBlank: true }) }}
        >
          {en ? 'Blank' : '留空'}
        </button>
        {dataOverrideButton(child)}
      </div>
    ))
    if (child.instance && !dis.has('symbolID')) push('components', (
      <div className="sketch-override-symbol-row" key="symbol">
        <label className="labeled-select">
          <span>{child.name}</span>
          <AppSelect
            ariaLabel={en ? `Symbol override ${child.name}` : `嵌套组件覆盖 ${child.name}`}
            value={child.visible ? child.instance.componentId : '__none__'}
            disabled={locked}
            options={[
              { value: '__none__', label: en ? 'None (Hidden)' : '无（隐藏）' },
              ...overrideState.catalogFor(child.instance.componentId).map(c => ({ value: c.id, label: c.name })),
            ]}
            onChange={next => {
              if (locked || dis.has('symbolID')) return
              if (next === '__none__') {
                editor.updateProperties([child.id], node => { node.visible = false }, '隐藏嵌套组件')
              } else {
                editor.swapInstance(child.id, next, preserveSize || inSketchStack(doc, child.id, editor.parentMap(doc)), !child.visible)
              }
            }}
          />
        </label>
        <button type="button" className="text-button sketch-override-focus"
          data-testid={`sketch-override-focus-${child.id}`}
          aria-label={en ? `Focus nested component ${child.name}` : `聚焦嵌套组件 ${child.name}`}
          disabled={locked}
          onClick={() => { if (!locked) editor.select([child.id]) }}>
          <ChevronRight size={12} aria-hidden="true" />
        </button>
      </div>
    ))
    const imageFillIdx = child.fills.findIndex(f => f.kind === 'image')
    const solidFillIdx = !dis.has('image') && child.kind !== 'text' && !child.instance
      ? child.fills.findIndex(f => f.kind === 'solid')
      : -1
    const imageOverrideIdx = !dis.has('image') ? (imageFillIdx >= 0 ? imageFillIdx : solidFillIdx) : -1
    const imageFill = imageOverrideIdx >= 0 ? child.fills[imageOverrideIdx] : undefined
    const actualImageFill = imageFill?.kind === 'image' ? imageFill : undefined
    const resizeBehavior = actualImageFill?.tile ? 'tile' : actualImageFill?.fit === 'contain' ? 'fit' : actualImageFill?.fit === 'stretch' ? 'stretch' : 'fill'
    const sourceImageIdx = sourceChild ? sourceChild.fills.findIndex(f => f.kind === 'image') : -1
    const sourceImage = sourceImageIdx >= 0 ? sourceChild?.fills[sourceImageIdx]?.image : undefined
    const currentImage = imageFillIdx >= 0 ? child.fills[imageFillIdx]?.image : undefined
    const canClearImageOverride = !dis.has('image') && imageOverrideIdx >= 0 && (
      currentImage !== sourceImage || (imageFillIdx >= 0 && sourceImageIdx < 0)
    )
    const hasFillColorVar = colorVariables.length > 0 && child.fills.length > 0 && !dis.has('fillColor') && !dis.has('tintColor')
    if (imageOverrideIdx >= 0) push('images', (
      <div className="sketch-override-image" data-testid={`sketch-image-override-${child.id}`} key="image">
        {actualImageFill && (
          <label className="labeled-select">
            <span>{en ? `${child.name} resize` : `${child.name} 填充模式`}</span>
            <AppSelect<'fill' | 'fit' | 'stretch' | 'tile'>
              ariaLabel={en ? `Image resize ${child.name}` : `图片填充模式 ${child.name}`}
              value={resizeBehavior}
              disabled={locked}
              options={[
                { value: 'fill', label: en ? 'Fill' : '填充' },
                { value: 'fit', label: en ? 'Fit' : '适应' },
                { value: 'stretch', label: en ? 'Stretch' : '拉伸' },
                { value: 'tile', label: en ? 'Tile' : '平铺' },
              ]}
              onChange={mode => {
                if (locked || dis.has('image')) return
                editor.updateProperties([child.id], node => {
                  const targetFill = node.fills[imageFillIdx]
                  if (!targetFill) return
                  if (mode === 'tile') {
                    targetFill.fit = 'cover'
                    targetFill.tile = defaultPatternTile()
                  } else {
                    delete targetFill.tile
                    targetFill.fit = mode === 'fit' ? 'contain' : mode === 'stretch' ? 'stretch' : 'cover'
                  }
                }, '覆盖实例图片填充模式')
              }}
            />
          </label>
        )}
        <SketchImageSourceOverride
          editor={editor}
          doc={doc}
          child={child}
          fillIndex={imageOverrideIdx}
          image={actualImageFill?.image}
          disabled={locked}
          en={en}
          tr={tr}
          canClear={canClearImageOverride}
          onClear={() => {
            if (locked || dis.has('image')) return
            editOverride(child.id, '清除实例图片覆盖', fields => {
              delete fields.fills
              delete fields.image
            })
          }}
        />
        {dataOverrideButton(child)}
      </div>
    ))
    if (child.kind === 'text' && textStyles.length > 0 && !dis.has('textStyle')) push('text', (
      <label className="labeled-select" key="textStyle">
        <span>{en ? `${child.name} text style` : `${child.name} 文本样式`}</span>
        <AppSelect
          ariaLabel={en ? `Text style override ${child.name}` : `文本样式覆盖 ${child.name}`}
          value={child.styleRefs?.textStyle ?? ''}
          disabled={locked}
          options={[
            { value: '', label: en ? 'Default' : '默认' },
            ...textStyles.map(([id, style]) => ({ value: id, label: style.name })),
          ]}
          onChange={styleId => {
            if (locked || dis.has('textStyle')) return
            const sourceRefs = overrideObject(sourceChild?.styleRefs) ?? {}
            const sourceBindings = overrideObject(sourceChild?.bindings) ?? {}
            editOverride(child.id, '覆盖实例文本样式', fields => {
              if (styleId && (!doc.designSystem?.styles[styleId] || doc.designSystem.styles[styleId].kind !== 'text')) return
              updateOverrideMapEntry(fields, 'styleRefs', sourceRefs, 'textStyle', styleId)
              delete fields.textStyle
              delete fields.fontSize
              if (styleId) clearStyleBindings(fields, sourceBindings, textStyleBindingPaths)
              else restoreStyleBindings(fields, sourceBindings, textStyleBindingPaths)
            })
          }}
        />
      </label>
    ))
    const attrs = textAttrControls(child, sourceChild, dis)
    if (attrs) push('textAttributes', <div key="textAttrs" className="sketch-override-text-attributes">{attrs}</div>)
    if (child.kind !== 'text' && !child.instance && layerStyles.length > 0 && !dis.has('layerStyle')) push('layerStyles', (
      <label className="labeled-select" key="layerStyle">
        <span>{en ? `${child.name} layer style` : `${child.name} 图层样式`}</span>
        <AppSelect
          ariaLabel={en ? `Layer style override ${child.name}` : `图层样式覆盖 ${child.name}`}
          value={child.styleRefs?.fills ?? ''}
          disabled={locked}
          options={[
            { value: '', label: en ? 'Default' : '默认' },
            ...layerStyles.map(([id, style]) => ({ value: id, label: style.name })),
          ]}
          onChange={styleId => {
            if (locked || dis.has('layerStyle')) return
            const sourceRefs = overrideObject(sourceChild?.styleRefs) ?? {}
            const sourceBindings = overrideObject(sourceChild?.bindings) ?? {}
            editOverride(child.id, '覆盖实例图层样式', fields => {
              if (styleId && (!doc.designSystem?.styles[styleId] || doc.designSystem.styles[styleId].kind !== 'paint')) return
              updateOverrideMapEntry(fields, 'styleRefs', sourceRefs, 'fills', styleId)
              if (styleId) {
                const style = doc.designSystem?.styles[styleId]
                fields.strokes = cloneValue(style?.strokes ?? [])
                fields.effects = cloneValue(style?.effects ?? [])
                delete fields.fills
                delete fields.radii
                delete fields.cornerStyle
                delete fields.cornerStyles
                delete fields.autoCorners
                delete fields.smoothing
                delete fields.sketchLayerStyleOverridden
                clearStyleBindings(fields, sourceBindings, layerStyleBindingPaths)
                const fade = readSharedStyleFade(doc, styleId)
                fields.sketchFade = fade ? cloneValue(fade) : null
                const context = readSharedStyleContext(doc, styleId)
                if (context) {
                  fields.opacity = context.opacity
                  fields.blend = context.blend
                }
              } else {
                restoreStyleBindings(fields, sourceBindings, layerStyleBindingPaths)
                delete fields.strokes
                delete fields.effects
                delete fields.sketchFade
                delete fields.opacity
                delete fields.blend
              }
            })
          }}
        />
      </label>
    ))
    if (hasFillColorVar) push('colors', (
      <label className="labeled-select" key="colorVar">
        <span>{en ? `${child.name} color variable` : `${child.name} 颜色变量`}</span>
        <AppSelect
          ariaLabel={en ? `Color variable override ${child.name}` : `颜色变量覆盖 ${child.name}`}
          value={child.bindings?.['fills.0.color'] ?? ''}
          disabled={locked}
          options={[
            { value: '', label: en ? 'Default' : '默认' },
            ...colorVariables.map(([id, variable]) => ({ value: id, label: variable.name })),
          ]}
          onChange={varId => {
            if (locked || dis.has('fillColor') || dis.has('tintColor')) return
            const sourceBindings = overrideObject(sourceChild?.bindings) ?? {}
            editOverride(child.id, '覆盖实例颜色变量', fields => {
              updateOverrideMapEntry(fields, 'bindings', sourceBindings, 'fills.0.color', varId)
            })
          }}
        />
      </label>
    ))
    if (!dis.has('tintColor') && (child.fills.length > 0 || !!child.instance || child.kind === 'frame' || child.kind === 'group')) {
      const containerTint = !!child.instance || child.kind === 'frame'
      const tintPaint = child.fills.find(entry => entry.id === 'sketch-instance-tint') ??
        (containerTint ? undefined : child.fills.find(entry => entry.kind === 'solid' && entry.visible))
      const tintColor = tintPaint?.color && /^#[0-9a-f]{6}$/i.test(tintPaint.color) ? tintPaint.color.toLowerCase() : '#000000'
      const applyTint = (color: string) => {
        if (locked || dis.has('tintColor')) return
        const nextColor = color.toLowerCase()
        if (!/^#[0-9a-f]{6}$/i.test(nextColor)) return
        editOverride(child.id, '覆盖实例色调', fields => {
          const fills: Paint[] = Array.isArray(fields.fills)
            ? cloneValue(fields.fills as Paint[])
            : cloneValue(sourceChild?.fills ?? child.fills)
          const container = !!child.instance || child.kind === 'frame'
          const tintIdIndex = fills.findIndex(entry => entry.id === 'sketch-instance-tint')
          const targetIndex = tintIdIndex >= 0
            ? tintIdIndex
            : container
              ? -1
              : fills.findIndex(entry => entry.kind === 'solid' && !entry.id.startsWith('sketch-'))
          let mutatedIndex: number
          if (targetIndex >= 0) {
            const targetTint = fills[targetIndex]
            targetTint.kind = 'solid'
            targetTint.color = nextColor
            targetTint.visible = true
            mutatedIndex = targetIndex
          } else if (container) {
            fills.push({ ...paint(nextColor), id: 'sketch-instance-tint' })
            mutatedIndex = fills.length - 1
          } else {
            fills.push(paint(nextColor))
            mutatedIndex = fills.length - 1
          }
          fields.fills = fills
          const sourceBindings = overrideObject(sourceChild?.bindings) ?? {}
          clearStyleBindings(fields, sourceBindings, path => path === `fills.${mutatedIndex}.color`)
        })
      }
      const caption = en ? `Tint override ${child.name}` : `色调覆盖 ${child.name}`
      push('colors', <div className="component-text sketch-override-tint" key="tint">
        <ColorSwatchPicker value={tintColor} disabled={locked} label={caption} onChange={applyTint} />
        <DraftInput editor={editor} value={tintColor} disabled={locked} aria-label={caption}
          data-testid={`sketch-override-tint-${child.id}`} revertOnInvalid
          validate={value => /^#[0-9a-f]{6}$/i.test(value)} onCommit={applyTint} />
      </div>)
    }
    if (hasHotspotFlow(child) && !dis.has('flowDestination')) push('components', (() => {
      const sourceFields = instanceOverrideFields(doc, child.id)
      const hasExplicit = !!sourceFields && Object.hasOwn(sourceFields, 'prototypeInteractions')
      const interactions = effectivePrototypeInteractions(doc, child.id)
      const primary = interactions.find(event => !event.condition &&
        event.actions.some(action => action.kind === 'navigate' || action.kind === 'overlay' || action.kind === 'back')) ??
        interactions.find(event => !event.condition && event.trigger === 'click')
      const action = primary?.actions.find(item => item.kind === 'navigate' || item.kind === 'overlay' || item.kind === 'back')
      const current = !hasExplicit ? '__default__'
        : interactions.length === 0 ? '__none__'
        : action?.kind === 'back' ? '__back__'
        : action?.target ?? '__none__'
      const frames = sketchFrameTargets(doc).flatMap(group => group.frames).filter(frame => frame.id !== child.id)
      return <label className="labeled-select sketch-override-hotspot" key="hotspot">
        <span>{en ? `${child.name} hotspot target` : `${child.name} 热区目标`}</span>
        <AppSelect
          ariaLabel={en ? `Hotspot destination override ${child.name}` : `热区目标覆盖 ${child.name}`}
          value={current}
          disabled={locked}
          options={[
            { value: '__default__', label: en ? 'Default' : '默认' },
            { value: '__none__', label: en ? 'None' : '无' },
            { value: '__back__', label: en ? 'Back' : '返回' },
            ...frames.map(frame => ({ value: frame.id, label: frame.name })),
          ]}
          onChange={next => {
            if (locked || dis.has('flowDestination')) return
            editOverride(child.id, '覆盖实例热区目标', fields => {
              if (next === '__default__') {
                delete fields.prototypeInteractions
                return
              }
              if (next === '__none__') {
                fields.prototypeInteractions = []
                return
              }
              if (next === '__back__') {
                fields.prototypeInteractions = [{ trigger: 'click', actions: [{ kind: 'back' }] }]
                return
              }
              const targetNode = doc.nodes[next]
              fields.prototypeInteractions = [{
                trigger: 'click',
                actions: [{ kind: targetNode && readSketchNodeBinding(doc, targetNode, 'sketchOverlay') !== undefined ? 'overlay' : 'navigate', target: next, transitionStyle: 'none' }],
              }]
            })
          }}
        />
      </label>
    })())
    for (const group of groupOrder) {
      const content = parts[group]
      if (!content?.length) continue
      add(group, <div key={`${group}-${child.id}`} className="sketch-override-item"
        data-testid={`sketch-override-${child.id}`} data-override-group={group}
        onPointerEnter={event => {
          setResetPreview(event.altKey ? child.id : undefined)
          editor.set({ sketchColorHover: [child.id] })
        }}
        onPointerMove={event => setResetPreview(event.altKey ? child.id : undefined)}
        onPointerOver={event => setResetPreview(event.altKey ? child.id : undefined)}
        onPointerLeave={() => clearHover(child.id)}
        onMouseEnter={event => {
          setResetPreview(event.altKey ? child.id : undefined)
          editor.set({ sketchColorHover: [child.id] })
        }}
        onMouseMove={event => setResetPreview(event.altKey ? child.id : undefined)}
        onMouseLeave={() => clearHover(child.id)}>
        {content}
        {resetPreview === child.id && (
          <button type="button" className="text-button sketch-override-reset-row"
            data-testid={`sketch-override-reset-${child.id}`}
            aria-label={en ? `Reset overrides ${child.name}` : `重置覆盖 ${child.name}`}
            disabled={locked}
            onClick={() => { if (!locked) editor.resetInstance(child.id) }}>
            {en ? 'Reset Overrides' : '重置覆盖内容'}
          </button>
        )}
      </div>)
    }
  }
  return (
    <div className="sketch-symbol-overrides" data-testid="sketch-symbol-overrides">
      <div className="sketch-symbol-overrides-header">
        <h4>{en ? 'Overrides' : '覆盖内容'}</h4>
        {hasAnyOverride && (
          <button
            type="button"
            className="text-button"
            data-testid="sketch-reset-overrides"
            aria-label={en ? 'Reset all overrides' : '重置全部覆盖'}
            disabled={locked}
            onClick={() => { if (!locked) editor.resetInstance(instance.id) }}
          >
            <RotateCcw size={12} aria-hidden="true" />
            {en ? 'Reset' : '重置'}
          </button>
        )}
      </div>
      {groupOrder.map(group => {
        const items = grouped.get(group)
        return items?.length ? <section key={group} className="sketch-override-group"
          data-override-group={group} aria-label={titles[group][en ? 1 : 0]}>
          <h5>{titles[group][en ? 1 : 0]}</h5>
          {items}
        </section> : null
      })}
      {!locked && dataOverrideChild && <SketchDataDialog editor={editor} overrideChildId={dataOverrideChild} onClose={() => setDataOverrideChild(null)} />}
    </div>
  )
}

function SketchComponentSettingsButton({ editor, node, en, locked }: {
  editor: Editor; node: DesignNode; en: boolean; locked: boolean
}) {
  const [open, setOpen] = useState(false)
  if (!node.component && !node.componentSet) return null
  const availability = readSketchNodeBinding(editor.state.doc, node, 'sketchComponentAvailability') ?? 'all'
  const title = en ? 'Component Settings' : '组件设置'
  return <div className="sketch-component-settings">
    <button type="button" className="text-button" aria-label={en ? 'Component Settings' : '组件设置'}
      data-testid="sketch-component-settings" aria-expanded={open} disabled={locked}
      onClick={() => setOpen(value => !value)}>⚙</button>
    {open && <div className="sketch-component-settings-dialog" role="dialog" aria-label={title}
      data-testid="sketch-component-settings-dialog">
      <h4>{title}</h4>
      <label className="labeled-select">
        <span>{en ? 'Availability' : '可用性'}</span>
        <AppSelect
          ariaLabel={en ? 'Availability' : '可用性'}
          triggerTestId="sketch-component-availability"
          value={availability}
          disabled={locked}
          options={[
            { value: 'all', label: en ? 'All Documents' : '所有文档' },
            { value: 'document', label: en ? 'Current Document' : '当前文档' },
            { value: 'hidden', label: en ? 'Hidden' : '隐藏' },
          ]}
          onChange={next => {
            if (locked) return
            editor.updateProperties([node.id], (target, draft) => {
              setSketchNodeBinding(draft, target, 'sketchComponentAvailability', next)
            }, en ? 'Set component availability' : '设置组件可用性')
          }}
        />
      </label>
      <button type="button" className="text-button" onClick={() => setOpen(false)}>{en ? 'Done' : '完成'}</button>
    </div>}
  </div>
}

export function ComponentPanel({
  editor,
  node: n,
  ids,
}: {
  editor: Editor
  node: DesignNode
  ids: string[]
}) {
  const d = editor.state.doc,
    parents = editor.parentMap(d),
    definition = definitionOwner(d, n.id, parents),
    owner = instanceOwner(d, n.id),
    target = n.instance ? n : d.nodes[owner || ''],
    source = d.nodes[target?.instance?.componentId || ''],
    set = source ? family(d, source.id, parents) : undefined
  const { locale, tr } = usePropertyText()
  const en = locale === 'en'
  const {uiMode,sketchPreserveInstanceSize,sketchUseCommandBarReplace} = useInterfacePreferences()
  useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const readOnly = useSyncExternalStore(editor.subscribe, () => editor.readOnly, () => editor.readOnly)
  const sketch = uiMode === 'sketch'
  const protectedScope = useMemo(() => createProtectedNodeScope(d, parents), [d, parents])
  const pageProtected = isProtectedPage(d, editor.state.page)
  const nodeProtected = (nodeId: string) => protectedNodeReason(d, nodeId, protectedScope) !== null
  const locked = readOnly || pageProtected || isEffectivelyLocked(d, n.id, parents) || nodeProtected(n.id)
  const instanceLocked = locked || (!!target && (isEffectivelyLocked(d, target.id, parents) || nodeProtected(target.id)))
  const [propertyName, setPropertyName] = useState(''),
    [axisName, setAxisName] = useState(''),
    [setPropName, setSetPropName] = useState(''),
    [setPropKind, setSetPropKind] = useState<ComponentProperty['kind']>('text'),
    [docLinkUri, setDocLinkUri] = useState(''),
    [docLinkLabel, setDocLinkLabel] = useState(''),
    [swapQuery, setSwapQuery] = useState(''),
    [swapSourceFilter, setSwapSourceFilter] = useState<'all' | 'document' | string>('all'),
    [variantConflict, setVariantConflict] = useState<{
      nodeId: string; setId: string; axis: string; desired: string; rivalId: string; current: string
    } | null>(null)
  const listScope = useId()
  const variants = n.component?.variants || {},
    sourceProps = source ? effectiveComponentProperties(d, source.id) : {}
  const ownVariantSet = n.component ? family(d, n.id, parents) : undefined
  useEffect(() => {
    setVariantConflict(null)
  }, [n.id, ownVariantSet?.id])
  const memberEffectiveProps = n.component ? effectiveComponentProperties(d, n.id) : {}
  const variantRoot = sketch ? (n.componentSet || dormantVariantSet(d,n) ? n
    : variantOwner(d, source?.id ?? n.id, parents)) : undefined
  const hasComponentContext = Boolean(n.component || n.componentSet || owner || definition)
  const masters = useMemo(
    () => (hasComponentContext ? Object.values(d.nodes).filter(node => node.component) : []),
    [d, hasComponentContext],
  )
  const hasInstanceSlots = Boolean(target?.instance && source?.component?.slots && Object.keys(source.component.slots).length > 0)
  const slotCandidates = useMemo(() => {
    if (!hasInstanceSlots || !target) return []
    return Object.values(d.nodes).filter(candidate =>
      candidate.id !== target.id &&
      !candidate.instanceOrigin &&
      !candidate.component &&
      !candidate.componentSet &&
      !isEffectivelyLocked(d, candidate.id, parents) &&
      protectedNodeReason(d, candidate.id, protectedScope) === null &&
      !definitionOwner(d, candidate.id, parents),
    )
  }, [d, hasInstanceSlots, parents, protectedScope, target])
  const masterDescendants = useMemo(
    () => (n.component ? collectSubtreeDescendants(d, n.id) : []),
    [d, n.component, n.id],
  )
  const exposedNestedInstances = useMemo(() => {
    const exposed = source?.component?.exposedInstances
    if (!target?.instance || !exposed?.length) return []
    const exposedSet = new Set(exposed)
    return collectSubtreeDescendants(d, target.id).filter(child =>
      !!child.instance && exposedSet.has(relativeInstanceLayerKey(target, child)),
    )
  }, [d, source, target])
  if (variantRoot && !variantRoot.componentSet) return <section className="component-panel">
    <h3>{variantRoot.name}</h3>
    <SketchVariantEditor key={variantRoot.id} editor={editor} owner={variantRoot}/>
    <p className="muted">{locale==='en' ? 'Resolve variant issues to switch instances. Existing links are preserved.'
      : '解决变体问题后即可切换实例。现有链接会保留。'}</p>
    {target?.instance && <button onClick={() => editor.goToMain(target.id)}>{tr('定位主组件')}</button>}
  </section>
  if (!n.component && !n.componentSet && !owner && !definition)
    return (
      <section>
        <h3>{tr('组件')}</h3>
        <button className="text-button" disabled={locked}
          onClick={() => { if (!locked) void dispatchEditorCommand(editor, 'create-component') }}>
          {tr('◇ 创建组件')}
        </button>
        {ids.length > 1 && ids.every((id) => d.nodes[id].component) && (
          <button disabled={locked || ids.some(id => isEffectivelyLocked(d, id, parents) || nodeProtected(id))} onClick={() => { if (!locked) editor.combineVariants() }}>{tr('组合为变体')}</button>
        )}
      </section>
    )
  const sourceSet = sketch && n.component ? ownVariantSet : undefined
  const editableSet = n.componentSet ? n : sourceSet
  const members = editableSet ? variantMembers(d,editableSet) : []
  const setMemberIds = new Set(members)
  const safeSwapDefault = masters.find(master => !setMemberIds.has(master.id) && master.id !== n.id && (!ownVariantSet || variantOwner(d, master.id, parents)?.id !== ownVariantSet.id))
  const siblings = set ? variantMembers(d,set) : []
  const choices = (axis:string) => editableSet
    ? sketchVariantChoices(d, editableSet, axis, members.map(id => d.nodes[id].component!.variants[axis])) : []
  const isValidVariantValue = (axis: string, candidate: string) => {
    const trimmed = candidate.trim()
    if (!validVariantValue(trimmed)) return false
    if (!ownVariantSet) return true
    const nextVariants = { ...variants, [axis]: trimmed }
    const keys = Object.keys(nextVariants)
    return !variantMembers(d, ownVariantSet).some(memberId => {
      if (memberId === n.id) return false
      const other = d.nodes[memberId]?.component?.variants
      if (!other || Object.keys(other).length !== keys.length) return false
      return keys.every(key => other[key] === nextVariants[key])
    })
  }
  const variantAxis = (axis: string, value?: string, axisIndex = 0, axisCount = 1) => <div key={axis} className="sketch-variant-axis">
    <DraftInput editor={editor} value={axis} aria-label={locale === 'en' ? 'Property name' : '属性名称'}
      disabled={!editableSet || locked} normalize={input => input.trim()} revertOnInvalid
      validate={next => validVariantAxisName(next)}
      onCommit={next => { if (!locked && editableSet) renameSketchVariantAxis(editor, editableSet.id, axis, next) }} />
    {value === undefined
      ? <span>{choices(axis).join(', ')}</span>
      : <DraftInput editor={editor} value={value} suggestions={choices(axis)} disabled={locked} normalize={input => input.trim()}
          validate={next => isValidVariantValue(axis, next)} revertOnInvalid
          aria-label={locale === 'en' ? `Variant value ${axis}` : `变体值 ${axis}`}
          onCommit={next => { if (!locked) setSketchVariantValue(editor, n.id, axis, next) }} />}
    {editableSet && <VariantPropertyButton editor={editor} owner={editableSet} axis={axis} value={value}/>}
    {editableSet && sketch && <>
      <button type="button" aria-label={variantActionLabels[locale].up(axis)}
        data-testid={`sketch-variant-axis-up-${axis}`} disabled={locked || axisIndex === 0}
        onClick={() => { if (!locked) editor.reorderVariantAxis(editableSet.id, axis, -1) }}>↑</button>
      <button type="button" aria-label={variantActionLabels[locale].down(axis)}
        data-testid={`sketch-variant-axis-down-${axis}`} disabled={locked || axisIndex >= axisCount - 1}
        onClick={() => { if (!locked) editor.reorderVariantAxis(editableSet.id, axis, 1) }}>↓</button>
      <button type="button" aria-label={variantActionLabels[locale].remove(axis)}
        data-testid={`sketch-variant-axis-delete-${axis}`} disabled={locked}
        onClick={() => { if (!locked) editor.removeVariantAxis(editableSet.id, axis) }}>×</button>
    </>}
  </div>
  const allowedProperty = sketch && source ? sketchSourcePropertyFilter(d, source) : () => true
  const nestedMasterInstances = masterDescendants.filter(child => !!child.instance && !child.instanceOrigin)
  const sourceLibraryName = (id: string) => sketchAssetOwner(d, 'symbols', id)?.name
  const libraryOwnedDisabled = (id: string) => {
    if (sketchSymbolDisabled(d, id)) return true
    const owner = sketchAssetOwner(d, 'symbols', id)
    return !!owner && sketchLibraryDisabledForDocument(d, owner.id)
  }
  const sketchSwapRaw = sketch
    ? sketchComponentEntries(d, target?.instance?.componentId).flatMap(c => {
        if (libraryOwnedDisabled(c.id)) return []
        const ownerSet = family(d, c.id, parents)
        const owner = sketchAssetOwner(d, 'symbols', c.id)
        const sourceLabel = owner?.name
        const suffix = [ownerSet?.name, sourceLabel && sourceLabel !== ownerSet?.name ? sourceLabel : undefined].filter(Boolean).join(' · ')
        const label = suffix ? `${c.name} · ${suffix}` : c.name
        return [{
          value: c.id,
          label,
          group: sourceLabel ?? (en ? 'Current Document' : '当前文档'),
          preview: <SketchAssetPreview doc={d} item={{ id: c.id, name: c.name }} category="symbols" icon={<span aria-hidden="true" />} />,
        }]
      })
    : []
  const labelCounts = new Map<string, number>()
  for (const option of sketchSwapRaw) labelCounts.set(option.label, (labelCounts.get(option.label) ?? 0) + 1)
  const swapOptions = sketch
    ? sketchSwapRaw.map(option => ({
        value: option.value,
        label: (labelCounts.get(option.label) ?? 0) > 1 ? `${option.label} · ${option.value.slice(0, 8)}` : option.label,
        group: option.group,
        labelNode: (
          <span className="sketch-swap-option">
            <span className="sketch-swap-option-preview">{option.preview}</span>
            <span>{option.label}</span>
          </span>
        ),
      }))
    : masters.map(c => {
        const ownerSet = family(d, c.id, parents)
        return { value: c.id, label: ownerSet ? `${ownerSet.name} / ${c.name}` : c.name }
      })
  const swapSelectedLabel = swapOptions.find(option => option.value === target?.instance?.componentId)?.label
  const swapSearch = (
    <input type="search" data-testid="instance-swap-search"
      aria-label={en ? 'Search components to swap' : '搜索可替换组件'}
      placeholder={en ? 'Filter components…' : '搜索组件…'}
      value={swapQuery} autoFocus
      onChange={e => setSwapQuery(e.currentTarget.value)} />
  )
  const filteredSwapOptions = swapOptions
    .filter(item => !swapQuery.trim() || `${item.label} ${'group' in item ? item.group ?? '' : ''}`.toLowerCase().includes(swapQuery.trim().toLowerCase()))
    .map(item => ({
      ...item,
      triggerLabel: item.label,
      label: ('labelNode' in item && item.labelNode ? item.labelNode : item.label) as ReactNode,
    }))
  return (
    <section className="component-panel">
      {!(sketch && target?.instance && source) && <h3>
        {sourceSet ? (locale === 'en' ? 'Component Variant' : '组件变体')
          : tr(sketch && (n.component || n.componentSet) ? '组件' : n.componentSet ? '组件集' : n.component ? '主组件' : owner ? '组件实例' : '组件图层')}
      </h3>}
      {sketch && (n.component || n.componentSet) && <DraftInput editor={editor} value={(sourceSet || n).name}
        aria-label={locale === 'en' ? 'Component name' : '组件名称'} disabled={locked || (!!sourceSet && (isEffectivelyLocked(d, sourceSet.id, parents) || nodeProtected(sourceSet.id)))}
        validate={name => !!name.trim()} onCommit={name => { if (!locked) editor.updateProperties([(sourceSet || n).id], { name }, '重命名组件') }} />}
      {sketch && editableSet && <SketchVariantEditor key={editableSet.id} editor={editor} owner={editableSet} />}
      {sketch && editableSet && <VariantPropertyButton editor={editor} owner={editableSet}/>}
      {n.component && (
        <>
          {sketch && <SketchComponentSettingsButton editor={editor} node={n} en={en} locked={locked} />}
          {sketch && <SketchSourceOverrideSettings editor={editor} sources={[n]} />}
          {sketch && <label className="check-row sketch-show-fills-as-instances">
            <input type="checkbox" data-testid="sketch-show-fills-as-instances"
              checked={readSketchNodeBinding(d, n, 'sketchIncludeBackgroundInInstance') !== 'false'}
              disabled={locked}
              onChange={event => {
                if (locked) return
                const checked = event.currentTarget.checked
                editor.updateProperties([n.id], (node, draft) => {
                  setSketchNodeBinding(draft, node, 'sketchIncludeBackgroundInInstance', checked ? 'true' : 'false')
                }, '设置实例显示填充')
              }} />
            <span>{en ? 'Show fills as instances' : '在实例中显示填充'}</span>
          </label>}
          <div className="component-actions">
            <button disabled={locked} onClick={() => { if (!locked) editor.insertComponent(n.id) }}>{tr('创建实例')}</button>
            <button disabled={locked} onClick={() => { if (!locked) editor.addVariant(n.id) }}>{tr('添加变体')}</button>
            {ids.length > 1 && ids.every((id) => d.nodes[id].component) && (
              <button disabled={locked || ids.some(id => isEffectivelyLocked(d, id, parents) || nodeProtected(id))} onClick={() => { if (!locked) editor.combineVariants() }}>{tr('组合为变体')}</button>
            )}
          </div>
          {(sketch && editableSet ? variantAxisOrder(d, editableSet, variants).map(axis=>[axis,variants[axis]]) : Object.entries(variants)).map(([axis, value], axisIndex, axes) => sketch ? variantAxis(axis, value, axisIndex, axes.length) : (
            <label key={axis} className="component-text">
              {axis}
              <DraftInput
                aria-label={locale === 'en' ? `Variant value ${axis}` : `变体值 ${axis}`}
                value={value}
                editor={editor}
                disabled={locked}
                normalize={input => input.trim()}
                validate={next => validVariantValue(next)}
                revertOnInvalid
                onCommit={(nextVal) => {
                  const trimmed = nextVal.trim()
                  if (!trimmed || trimmed === value) { setVariantConflict(null); return }
                  const rival = ownVariantSet
                    ? variantMembers(d, ownVariantSet).find(mid => {
                        if (mid === n.id) return false
                        const mv = d.nodes[mid]?.component?.variants
                        return !!mv && Object.keys(mv).length === Object.keys(variants).length && Object.keys(variants).every(k => mv[k] === (k === axis ? trimmed : variants[k]))
                      })
                    : undefined
                  if (rival && ownVariantSet) {
                    setVariantConflict({ nodeId: n.id, setId: ownVariantSet.id, axis, desired: trimmed, rivalId: rival, current: value })
                    return
                  }
                  setVariantConflict(null)
                  editor.updateProperties([n.id], (node, draft) => {
                    if (node.component) {
                      node.component.variants[axis] = trimmed
                      syncVariantNameFromProperties(draft, node.id)
                    }
                  }, '修改变体值')
                }}
              />
            </label>
          ))}
          {!sketch && variantConflict && ownVariantSet && variantConflict.nodeId === n.id && variantConflict.setId === ownVariantSet.id && variantMembers(d, ownVariantSet).includes(variantConflict.rivalId) && (() => {
            const activeConflict = variantConflict
            const copy = { en: { warn: `Variant combination conflicts on "${activeConflict.axis}=${activeConflict.desired}".`, swap: 'Swap values' }, 'zh-CN': { warn: `变体组合「${activeConflict.axis}=${activeConflict.desired}」与已有变体冲突。`, swap: '与冲突变体交换值' } }[locale]
            return <div className="variant-conflict-banner" role="alert" data-testid="variant-conflict-banner">
              <span>{copy.warn}</span>
              <button type="button" data-testid="swap-conflicting-variant"
                disabled={locked || isEffectivelyLocked(d, activeConflict.rivalId, parents) || nodeProtected(activeConflict.rivalId)}
                onClick={() => {
                if (locked || activeConflict.nodeId !== n.id || activeConflict.setId !== ownVariantSet.id ||
                    isEffectivelyLocked(d, activeConflict.rivalId, parents) || nodeProtected(activeConflict.rivalId)) return
                const { nodeId, setId, axis, desired, rivalId, current } = activeConflict
                editor.change('交换冲突变体值', draft => {
                  const draftParents = allParents(draft)
                  if (family(draft, nodeId, draftParents)?.id !== setId || family(draft, rivalId, draftParents)?.id !== setId) return
                  if (isEffectivelyLocked(draft, nodeId, draftParents) || isEffectivelyLocked(draft, rivalId, draftParents)) return
                  const selfComp = draft.nodes[nodeId]?.component
                  const rivalComp = draft.nodes[rivalId]?.component
                  if (selfComp && rivalComp) {
                    selfComp.variants[axis] = desired
                    syncVariantNameFromProperties(draft, nodeId, draftParents)
                    rivalComp.variants[axis] = current
                    syncVariantNameFromProperties(draft, rivalId, draftParents)
                  }
                })
                setVariantConflict(null)
              }}>{copy.swap}</button>
            </div>
          })()}
          {Object.entries(n.component.slots || {}).map(([id, slot]) => <div className="component-property" key={id}><span>{locale === 'en' ? `Content slot: ${slot.name}` : `内容插槽：${slot.name}`}</span><button disabled={locked} onClick={() => { if (!locked) editor.removeComponentSlot(n.id, id) }}>{tr('移除插槽')}</button></div>)}
          {Object.entries(memberEffectiveProps).map(([id, p], propIndex, propEntries) => {
            const isSetProp = !!ownVariantSet?.componentSetProperties?.[id]
            const propOwnerId = isSetProp && ownVariantSet ? ownVariantSet.id : n.id
            const mutateProp = (fn: (prop: ComponentProperty) => void, label: string) => {
              if (locked) return
              editor.updateProperties([propOwnerId], node => {
                const map = isSetProp ? node.componentSetProperties : node.component?.properties
                const prop = map?.[id]
                if (prop) fn(prop)
              }, label)
            }
            const reorderProp = (delta: -1 | 1) => {
              if (locked) return
              const nextIndex = propIndex + delta
              if (nextIndex < 0 || nextIndex >= propEntries.length) return
              editor.updateProperties([propOwnerId], node => {
                const map = isSetProp ? node.componentSetProperties : node.component?.properties
                if (!map) return
                const list = Object.entries(map)
                const at = list.findIndex(([k]) => k === id)
                const to = at + delta
                if (at < 0 || to < 0 || to >= list.length) return
                const [moved] = list.splice(at, 1)
                list.splice(to, 0, moved)
                const reordered = Object.fromEntries(list)
                if (isSetProp) node.componentSetProperties = reordered
                else if (node.component) node.component.properties = reordered
              }, '调整组件属性顺序')
            }
            const propLabels = { en: { rename: `Property name ${p.name}`, up: 'Move property up', down: 'Move property down' }, 'zh-CN': { rename: `属性名 ${p.name}`, up: '上移属性', down: '下移属性' } }[locale]
            return (
              <div className="component-property" key={id}>
                {!sketch && <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                  <DraftInput
                    aria-label={propLabels.rename}
                    value={p.name}
                    disabled={locked}
                    normalize={text => text.trim()}
                    validate={text => !!text && !Object.entries(memberEffectiveProps).some(([k, v]) => k !== id && v.name === text)}
                    onCommit={nextName => mutateProp(prop => { prop.name = nextName }, '重命名组件属性')}
                  />
                  <button type="button" aria-label={propLabels.up} disabled={locked || propIndex === 0} onClick={() => reorderProp(-1)}>↑</button>
                  <button type="button" aria-label={propLabels.down} disabled={locked || propIndex === propEntries.length - 1} onClick={() => reorderProp(1)}>↓</button>
                </div>}
                <ValueInput
                  label={locale === 'en' ? `Default ${p.name}` : `默认 ${p.name}`}
                  kind={p.kind}
                  value={p.defaultValue}
                  components={masters}
                  preferredValues={p.preferredValues}
                  locale={locale}
                  disabled={locked}
                  onChange={(value) => {
                    if (!locked) mutateProp(prop => { prop.defaultValue = value; delete prop.variantValues }, '修改组件默认属性')
                  }}
                />
                {p.kind === 'instance-swap' && masters.length > 0 && (
                  <details className="component-preferred-values" data-testid={`preferred-values-${id}`}>
                    <summary>{locale === 'en' ? `Preferred values (${p.preferredValues?.length ?? 0})` : `首选替换值（${p.preferredValues?.length ?? 0}）`}</summary>
                    <div className="component-preferred-list">
                      {(() => {
                        const preferredSet = new Set(p.preferredValues ?? [])
                        return masters.map(m => {
                        const checked = preferredSet.has(m.id)
                        return (
                          <label key={m.id} className="check-row">
                            <input
                              type="checkbox"
                              aria-label={locale === 'en' ? `Prefer ${m.name} for ${p.name}` : `将 ${m.name} 设为 ${p.name} 首选`}
                              checked={checked}
                              disabled={locked}
                              onChange={event => {
                                if (locked) return
                                const nextChecked = event.currentTarget.checked
                                mutateProp(prop => {
                                  const current = new Set(prop.preferredValues ?? [])
                                  if (nextChecked) current.add(m.id)
                                  else current.delete(m.id)
                                  if (current.size) prop.preferredValues = [...current]
                                  else delete prop.preferredValues
                                }, '更新实例替换首选值')
                              }}
                            />
                            {m.name}
                          </label>
                        )
                      })
                      })()}
                    </div>
                  </details>
                )}
                <button
                  title={locale === 'en' ? `Delete property ${p.name}` : `删除属性 ${p.name}`}
                  disabled={locked}
                  onClick={() => {
                    if (locked) return
                    editor.change('删除组件属性', draft => {
                      if (isEffectivelyLocked(draft, propOwnerId)) return
                      removeComponentProperty(draft, propOwnerId, id)
                    })
                  }}
                >
                  {tr('移除属性')}
                </button>
              </div>
            )
          })}
          {!Object.keys(memberEffectiveProps).length && (
            <p className="muted">{tr('进入组件，选择文字、图层或嵌套实例以定义公开属性。')}</p>
          )}
          {nestedMasterInstances.length > 0 && (
            <details className="component-exposed-instances" data-testid="exposed-instances-editor">
              <summary>{locale === 'en' ? `Expose nested instances (${n.component.exposedInstances?.length ?? 0})` : `暴露嵌套实例（${n.component.exposedInstances?.length ?? 0}）`}</summary>
              {nestedMasterInstances.map(child => {
                const key = child.componentKey ?? child.id
                const exposed = (n.component!.exposedInstances ?? []).includes(key)
                return (
                  <label key={child.id} className="check-row">
                    <input
                      type="checkbox"
                      aria-label={locale === 'en' ? `Expose nested instance ${child.name}` : `暴露嵌套实例 ${child.name}`}
                      checked={exposed}
                      disabled={locked}
                      onChange={event => {
                        if (locked) return
                        const checked = event.currentTarget.checked
                        editor.updateProperties([n.id], node => {
                          const current = new Set(node.component!.exposedInstances ?? [])
                          if (checked) current.add(key)
                          else current.delete(key)
                          if (current.size) node.component!.exposedInstances = [...current]
                          else delete node.component!.exposedInstances
                        }, '设置暴露嵌套实例')
                      }}
                    />
                    {child.name}
                  </label>
                )
              })}
            </details>
          )}
          <details className="component-documentation" data-testid="component-documentation">
            <summary>{locale === 'en' ? 'Description & documentation' : '组件说明与文档链接'}</summary>
            <label className="component-text">
              <span>{locale === 'en' ? 'Description' : '组件说明'}</span>
              <DraftInput
                aria-label={locale === 'en' ? 'Component description' : '组件说明'}
                value={n.component.description ?? ''}
                disabled={locked}
                placeholder={locale === 'en' ? 'How to use this component…' : '填写组件使用说明…'}
                onCommit={next => {
                  if (locked) return
                  editor.updateProperties([n.id], node => {
                    const trimmed = next.trim()
                    if (trimmed) node.component!.description = trimmed
                    else delete node.component!.description
                  }, '更新组件说明')
                }}
              />
            </label>
            {(n.component.documentationLinks ?? []).map((link, idx) => (
              <div key={`${link.uri}-${idx}`} className="component-doc-link-row">
                <a href={link.uri} target="_blank" rel="noreferrer">{link.label || link.uri}</a>
                <button
                  type="button"
                  disabled={locked}
                  aria-label={locale === 'en' ? `Remove documentation link ${link.label || link.uri}` : `移除文档链接 ${link.label || link.uri}`}
                  onClick={() => {
                    if (locked) return
                    editor.updateProperties([n.id], node => {
                      const next = (node.component!.documentationLinks ?? []).filter((_, i) => i !== idx)
                      if (next.length) node.component!.documentationLinks = next
                      else delete node.component!.documentationLinks
                    }, '移除组件文档链接')
                  }}
                >
                  ×
                </button>
              </div>
            ))}
            <div className="component-doc-link-add">
              <input
                aria-label={locale === 'en' ? 'Documentation URL' : '文档链接 URL'}
                placeholder="https://…"
                disabled={locked}
                value={docLinkUri}
                onChange={e => setDocLinkUri(e.currentTarget.value)}
              />
              <input
                aria-label={locale === 'en' ? 'Documentation link label' : '链接标题'}
                placeholder={locale === 'en' ? 'Label (optional)' : '标题（可选）'}
                disabled={locked}
                value={docLinkLabel}
                onChange={e => setDocLinkLabel(e.currentTarget.value)}
              />
              <button
                type="button"
                data-testid="add-component-doc-link"
                disabled={locked || !isValidDocumentationUri(docLinkUri)}
                onClick={() => {
                  if (locked) return
                  const uri = docLinkUri.trim()
                  const label = docLinkLabel.trim()
                  if (!isValidDocumentationUri(uri)) return
                  editor.updateProperties([n.id], node => {
                    const current = node.component!.documentationLinks ?? []
                    if (current.length >= 16) return
                    node.component!.documentationLinks = [...current, label ? { uri, label } : { uri }]
                  }, '添加组件文档链接')
                  setDocLinkUri('')
                  setDocLinkLabel('')
                }}
              >
                {locale === 'en' ? 'Add link' : '添加链接'}
              </button>
            </div>
          </details>
          {!sketch && !ownVariantSet && (
            <div className="component-set-properties" data-testid="component-properties">
              <h4>{en ? 'Component properties' : '组件属性'}</h4>
              <div className="component-actions" data-testid="add-component-property">
                <input
                  aria-label={en ? 'New component property name' : '新增组件属性名'}
                  placeholder={en ? 'e.g. Label' : '例如：Label'}
                  value={setPropName}
                  disabled={locked}
                  onChange={e => setSetPropName(e.currentTarget.value)}
                />
                <AppSelect<ComponentProperty['kind']>
                  ariaLabel={en ? 'Component property kind' : '组件属性类型'}
                  value={setPropKind}
                  disabled={locked}
                  options={[
                    { value: 'text', label: en ? 'Text' : '文本' },
                    { value: 'boolean', label: en ? 'Boolean' : '布尔' },
                    { value: 'instance-swap', label: en ? 'Instance swap' : '实例替换', disabled: !masters.some(candidate => candidate.id !== n.id) },
                  ]}
                  onChange={kind => setSetPropKind(kind)}
                />
                <button
                  type="button"
                  data-testid="add-root-component-property"
                  disabled={locked || !setPropName.trim() || (setPropKind === 'instance-swap' && !safeSwapDefault)}
                  onClick={() => {
                    if (locked) return
                    const defaultVal = setPropKind === 'boolean' ? true : setPropKind === 'instance-swap' ? safeSwapDefault?.id : setPropName.trim()
                    if (defaultVal === undefined) return
                    editor.defineComponentProperty(n.id, setPropKind, setPropName.trim(), defaultVal)
                    setSetPropName('')
                  }}
                >
                  {en ? 'Add component property' : '新增组件属性'}
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {definition && definition !== n.id && !n.instanceOrigin && container(n) && !n.instance && (
        <div className="component-actions">
          <input aria-label={tr('内容插槽名称')} placeholder={tr('内容插槽名称')} value={propertyName} disabled={locked} onChange={e => setPropertyName(e.target.value)} />
          <button disabled={locked || !propertyName.trim()} onClick={() => { if (!locked) editor.declareComponentSlot(n.id, propertyName.trim()) }}>{tr('声明内容插槽')}</button>
        </div>
      )}
      {n.componentSet && (
        <>
          {sketch && <SketchComponentSettingsButton editor={editor} node={n} en={en} locked={locked} />}
          <button type="button" disabled={locked || !members.length || isEffectivelyLocked(d, members[0], parents) || nodeProtected(members[0])}
            onClick={() => { if (!locked && members[0]) editor.addVariant(members[0]) }}>{tr('添加变体')}</button>
          {(() => {
            const firstVariants = d.nodes[members[0]]?.component?.variants ?? {}
            const axes = variantAxisOrder(d, n, firstVariants)
            return axes.map((axis, axisIndex) => sketch ? variantAxis(axis, undefined, axisIndex, axes.length) : (
            <div key={axis} className="figma-variant-axis-row" data-testid={`figma-variant-axis-${axis}`} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <DraftInput
                editor={editor}
                value={axis}
                aria-label={({ en: `Variant property ${axis}`, 'zh-CN': `变体属性 ${axis}` })[locale]}
                disabled={locked}
                normalize={input => input.trim()}
                validate={input => {
                  const trimmed = input.trim()
                  if (!validVariantAxisName(trimmed)) return false
                  if (trimmed === axis) return true
                  return !variantMembers(d, n).some(mid => {
                    const memberVariants = d.nodes[mid]?.component?.variants
                    return !!memberVariants && Object.hasOwn(memberVariants, trimmed)
                  })
                }}
                onCommit={nextAxis => {
                  if (locked) return
                  const trimmed = nextAxis.trim()
                  if (!validVariantAxisName(trimmed) || trimmed === axis) return
                  if (variantMembers(d, n).some(mid => {
                    const memberVariants = d.nodes[mid]?.component?.variants
                    return !!memberVariants && Object.hasOwn(memberVariants, trimmed)
                  })) throw new Error('变体属性已存在')
                  editor.change('重命名变体属性', draft => {
                    const set = draft.nodes[n.id]
                    const members = variantMembers(draft, set)
                    const first = members.length ? draft.nodes[members[0]]?.component?.variants : undefined
                    const order = first ? variantAxisOrder(draft, set, first).map(name => name === axis ? trimmed : name) : []
                    for (const mid of members) {
                      const comp = draft.nodes[mid]?.component
                      if (!comp || !Object.hasOwn(comp.variants, axis)) continue
                      const val = comp.variants[axis]
                      delete comp.variants[axis]
                      comp.variants[trimmed] = val
                    }
                    renameVariantAxisBindingPaths(draft, n.id, axis, trimmed)
                    if (order.length) setVariantAxisOrder(draft, set, order)
                  })
                }}
              />
              <button type="button" aria-label={en ? `Move variant property ${axis} up` : `上移变体属性 ${axis}`}
                data-testid={`figma-variant-axis-up-${axis}`} disabled={locked || axisIndex === 0}
                onClick={() => { if (!locked) editor.reorderVariantAxis(n.id, axis, -1) }}>↑</button>
              <button type="button" aria-label={en ? `Move variant property ${axis} down` : `下移变体属性 ${axis}`}
                data-testid={`figma-variant-axis-down-${axis}`} disabled={locked || axisIndex >= axes.length - 1}
                onClick={() => { if (!locked) editor.reorderVariantAxis(n.id, axis, 1) }}>↓</button>
              <button type="button" aria-label={en ? `Delete variant property ${axis}` : `删除变体属性 ${axis}`}
                data-testid={`figma-variant-axis-delete-${axis}`} disabled={locked}
                onClick={() => { if (!locked) editor.removeVariantAxis(n.id, axis) }}>×</button>
              <span className="muted" style={{ fontSize: 11 }}>{choices(axis).join(', ')}</span>
            </div>
            ))
          })()}
          <p className="muted">{locale === 'en' ? `${members.length} ${members.length === 1 ? 'variant' : 'variants'}` : `${members.length} 个变体`}</p>
          {!sketch && <div className="component-actions">
            <input
              aria-label={tr('新增变体属性名')}
              placeholder={tr('例如：尺寸')}
              value={axisName}
              disabled={locked}
              onChange={(e) => setAxisName(e.target.value)}
            />
            <button
              disabled={locked || !axisName.trim()}
              onClick={() => {
                if (locked) return
                editor.addVariantAxis(n.id, axisName.trim())
                setAxisName('')
              }}
            >
              {tr('添加属性')}
            </button>
          </div>}
          {!sketch && (
            <div className="component-set-properties" data-testid="component-set-properties">
              <h4>{locale === 'en' ? 'Component properties' : '组件集属性'}</h4>
              {Object.entries(n.componentSetProperties ?? {}).map(([id, p], propIndex, propEntries) => {
                const reorderSetProp = (delta: -1 | 1) => {
                  if (locked) return
                  const to = propIndex + delta
                  if (to < 0 || to >= propEntries.length) return
                  editor.updateProperties([n.id], node => {
                    if (!node.componentSetProperties) return
                    const list = Object.entries(node.componentSetProperties)
                    const at = list.findIndex(([key]) => key === id)
                    const target = at + delta
                    if (at < 0 || target < 0 || target >= list.length) return
                    const [moved] = list.splice(at, 1)
                    list.splice(target, 0, moved)
                    node.componentSetProperties = Object.fromEntries(list)
                  }, '调整组件集属性顺序')
                }
                return (
                <div className="component-property" key={id} data-testid={`set-property-${id}`}>
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                    <DraftInput
                      aria-label={locale === 'en' ? `Set property name ${p.name}` : `组件集属性名 ${p.name}`}
                      value={p.name}
                      disabled={locked}
                      normalize={text => text.trim()}
                      validate={text => !!text && !Object.entries(n.componentSetProperties ?? {}).some(([k, v]) => k !== id && v.name === text)}
                      onCommit={nextName => {
                        if (locked) return
                        editor.updateProperties([n.id], node => {
                          if (node.componentSetProperties?.[id]) node.componentSetProperties[id].name = nextName
                        }, '重命名组件集属性')
                      }}
                    />
                    <button type="button" aria-label={tr('上移属性')} disabled={locked || propIndex === 0} onClick={() => reorderSetProp(-1)}>↑</button>
                    <button type="button" aria-label={tr('下移属性')} disabled={locked || propIndex === propEntries.length - 1} onClick={() => reorderSetProp(1)}>↓</button>
                  </div>
                  <ValueInput
                    label={locale === 'en' ? `Default ${p.name}` : `默认 ${p.name}`}
                    kind={p.kind}
                    value={p.defaultValue}
                    components={masters}
                    preferredValues={p.preferredValues}
                    locale={locale}
                    disabled={locked}
                    onChange={(value) => {
                      if (locked) return
                      editor.updateProperties([n.id], node => {
                        const prop = node.componentSetProperties?.[id]
                        if (!prop) return
                        prop.defaultValue = value
                        delete prop.variantValues
                      }, '修改组件集默认属性')
                    }}
                  />
                  {p.kind === 'instance-swap' && masters.length > 0 && (
                    <details className="component-preferred-values" data-testid={`set-preferred-values-${id}`}>
                      <summary>{locale === 'en' ? `Preferred values (${p.preferredValues?.length ?? 0})` : `首选替换值（${p.preferredValues?.length ?? 0}）`}</summary>
                      <div className="component-preferred-list">
                        {masters.map(m => {
                          const checked = (p.preferredValues ?? []).includes(m.id)
                          return (
                            <label key={m.id} className="check-row">
                              <input
                                type="checkbox"
                                aria-label={locale === 'en' ? `Prefer ${m.name} for ${p.name}` : `将 ${m.name} 设为 ${p.name} 首选`}
                                checked={checked}
                                disabled={locked}
                                onChange={event => {
                                  if (locked) return
                                  const nextChecked = event.currentTarget.checked
                                  editor.updateProperties([n.id], node => {
                                    const prop = node.componentSetProperties?.[id]
                                    if (!prop) return
                                    const current = new Set(prop.preferredValues ?? [])
                                    if (nextChecked) current.add(m.id)
                                    else current.delete(m.id)
                                    if (current.size) prop.preferredValues = [...current]
                                    else delete prop.preferredValues
                                  }, '更新组件集实例替换首选值')
                                }}
                              />
                              {m.name}
                            </label>
                          )
                        })}
                      </div>
                    </details>
                  )}
                  <button
                    type="button"
                    title={locale === 'en' ? `Delete set property ${p.name}` : `删除组件集属性 ${p.name}`}
                    disabled={locked}
                    onClick={() => {
                      if (locked) return
                      editor.change('删除组件集属性', draft => {
                        if (isEffectivelyLocked(draft, n.id)) return
                        removeComponentProperty(draft, n.id, id)
                      })
                    }}
                  >
                    {tr('移除属性')}
                  </button>
                </div>
                )
              })}
              <div className="component-actions" data-testid="add-component-set-property">
                <input
                  aria-label={en ? 'New component property name' : '新增组件属性名'}
                  placeholder={en ? 'e.g. Label' : '例如：Label'}
                  value={setPropName}
                  disabled={locked}
                  onChange={e => setSetPropName(e.currentTarget.value)}
                />
                <AppSelect<ComponentProperty['kind']>
                  ariaLabel={locale === 'en' ? 'Component property kind' : '组件属性类型'}
                  value={setPropKind}
                  disabled={locked}
                  options={[
                    { value: 'text', label: locale === 'en' ? 'Text' : '文本' },
                    { value: 'boolean', label: locale === 'en' ? 'Boolean' : '布尔' },
                    { value: 'instance-swap', label: locale === 'en' ? 'Instance swap' : '实例替换', disabled: !masters.length },
                  ]}
                  onChange={kind => setSetPropKind(kind)}
                />
                <button
                  type="button"
                  disabled={locked || !setPropName.trim() || (setPropKind === 'instance-swap' && !safeSwapDefault)}
                  onClick={() => {
                    if (locked) return
                    const defaultVal = setPropKind === 'boolean' ? true : setPropKind === 'instance-swap' ? safeSwapDefault?.id : setPropName.trim()
                    if (defaultVal === undefined) return
                    editor.defineComponentSetProperty(n.id, setPropKind, setPropName.trim(), defaultVal)
                    setSetPropName('')
                  }}
                >
                  {locale === 'en' ? 'Add set property' : '新增组件属性'}
                </button>
              </div>
            </div>
          )}
          {!sketch && (() => {
            const setNestedInstances = members.flatMap(mid => collectSubtreeDescendants(d, mid).filter(child => !!child.instance && !child.instanceOrigin))
            const uniqueByKey = new Map<string, DesignNode>()
            for (const child of setNestedInstances) {
              const key = child.componentKey ?? child.id
              if (!uniqueByKey.has(key)) uniqueByKey.set(key, child)
            }
            if (!uniqueByKey.size) return null
            const exposedCount = [...uniqueByKey.keys()].filter(k => members.some(mid => (d.nodes[mid]?.component?.exposedInstances ?? []).includes(k))).length
            const setExposeTitle = ({ en: `Expose nested instances (${exposedCount})`, 'zh-CN': `暴露嵌套实例（${exposedCount}）` })[locale]
            return <details className="component-exposed-instances" data-testid="exposed-instances-editor">
              <summary>{setExposeTitle}</summary>
              {[...uniqueByKey.entries()].map(([key, child]) => {
                const exposed = members.some(mid => (d.nodes[mid]?.component?.exposedInstances ?? []).includes(key))
                return <label key={key} className="check-row">
                  <input type="checkbox" aria-label={child.name} checked={exposed} disabled={locked} onChange={event => {
                    if (locked) return
                    const checked = event.currentTarget.checked
                    editor.change('设置暴露嵌套实例', draft => {
                      const draftParents = allParents(draft)
                      const setNode = draft.nodes[n.id]
                      if (!setNode || isEffectivelyLocked(draft, setNode.id, draftParents)) return
                      for (const mid of variantMembers(draft, setNode)) {
                        if (isEffectivelyLocked(draft, mid, draftParents)) continue
                        const comp = draft.nodes[mid]?.component
                        if (!comp) continue
                        const cur = new Set(comp.exposedInstances ?? [])
                        if (checked) cur.add(key)
                        else cur.delete(key)
                        if (cur.size) comp.exposedInstances = [...cur]
                        else delete comp.exposedInstances
                      }
                    })
                  }} />
                  {child.name}
                </label>
              })}
            </details>
          })()}
          {members.map((id) => {
            const member = d.nodes[id]
            const entries = Object.entries(member.component!.variants)
            const valuesText = entries.map(([, v]) => v).join(' / ')
            const alreadyInName = entries.length > 0 && entries.every(([k, v]) => member.name.includes(`${k}=${v}`))
            const chipLabel = !valuesText || alreadyInName || member.name === valuesText
              ? member.name
              : `${member.name} · ${valuesText}`
            return (
              <button className="component-asset" key={id} onClick={() => editor.select([id])}>
                {chipLabel}
              </button>
            )
          })}
        </>
      )}
      {target?.instance && (
        <>
          {Object.entries(source?.component?.slots || {}).map(([id, slot]) => {
            const assigned = target.instance?.slotContents?.[id]
            return (
            <div className="component-property" key={id}>
              <span>{locale === 'en' ? `${slot.name} · ${assigned?.length ?? 'default'} ${assigned?.length === 1 ? 'content root' : 'content roots'}` : `${slot.name} · ${assigned?.length ?? '默认'} 个内容根`}</span>
              <AppSelect
                ariaLabel={locale === 'en' ? `Add content to slot ${slot.name}` : `向插槽 ${slot.name} 添加内容`}
                value=""
                disabled={instanceLocked}
                placeholder={tr('选择现有内容子树…')}
                options={[
                  { value: '', label: tr('选择现有内容子树…'), disabled: true },
                  ...slotCandidates.filter(candidate => !assigned?.includes(candidate.id)).map(candidate => ({ value: candidate.id, label: candidate.name })),
                ]}
                onChange={next => {
                  if (!instanceLocked && next) editor.assignComponentSlot(target.id, id, [...(target.instance?.slotContents?.[id] || []), next])
                }}
              />
              {!!assigned?.length && <button onClick={() => editor.select(assigned)}>{tr('选择插槽内容')}</button>}
              <button disabled={instanceLocked} onClick={() => { if (!instanceLocked) editor.assignComponentSlot(target.id, id, []) }}>{tr('清空')}</button>
              <button disabled={instanceLocked} onClick={() => { if (!instanceLocked) editor.assignComponentSlot(target.id, id, null) }}>{tr('恢复默认')}</button>
            </div>
            )
          })}
          {sketch && target?.instance && (
            <SketchLibraryActions
              editor={editor}
              id={source?.id ?? target.instance.componentId}
              category="symbols"
              instance={target.id}
            />
          )}
          {!sketch && <p className="component-source">{source?.name || tr('主组件缺失')}</p>}
          {!sketch && source?.component?.description && (
            <p className="muted component-description-readout">{source.component.description}</p>
          )}
          {sketch ? (() => {
            if (sketchUseCommandBarReplace) return <label className="sketch-instance-choice">
              <Orbit size={16}/><span className="component-source">{set?.name || source?.name || tr('主组件缺失')}</span>
              <button type="button" className="text-button" aria-label={tr('替换组件')}
                data-testid="sketch-replace-open-command-bar" disabled={instanceLocked}
                onClick={() => requestSketchSelectionReplacement(editor, 'component')}>
                {en ? 'Replace…' : '替换…'}
              </button>
            </label>
            const libraries = Object.entries(d.designSystem?.libraries ?? {})
              .flatMap(([id, library]) => sketchLibraryDisabledForDocument(d, id) ? [] : [[id, library.name || id] as const])
            const sketchRaw = sketchComponentEntries(d, target.instance.componentId)
              .filter(c => c.id === target.instance?.componentId || !libraryOwnedDisabled(c.id))
              .map(c => {
                const owner = sketchAssetOwner(d, 'symbols', c.id)
                const sourceLibrary = owner?.name ?? sourceLibraryName(c.id)
                const ownerSet = family(d, c.id, parents)
                const suffix = [ownerSet?.name, sourceLibrary && sourceLibrary !== ownerSet?.name ? sourceLibrary : undefined].filter(Boolean).join(' · ')
                const label = suffix ? `${c.name} · ${suffix}` : c.name
                return {
                  id: c.id, name: c.name,
                  libraryId: owner?.id,
                  library: sourceLibrary,
                  group: sourceLibrary || (en ? 'Current Document' : '当前文档'),
                  suffix,
                  label,
                }
              })
            const sketchLabelCounts = new Map<string, number>()
            for (const item of sketchRaw) sketchLabelCounts.set(item.label, (sketchLabelCounts.get(item.label) ?? 0) + 1)
            const sketchOptions = sketchRaw
              .map(item => ({
                ...item,
                displayLabel: (sketchLabelCounts.get(item.label) ?? 0) > 1 ? `${item.label} · ${item.id.slice(0, 8)}` : item.label,
              }))
              .filter(item => swapSourceFilter === 'all' ||
                (swapSourceFilter === 'document' ? !item.library : item.libraryId === swapSourceFilter || item.library === swapSourceFilter))
              .filter(item => !swapQuery.trim() || `${item.displayLabel} ${item.group}`.toLowerCase().includes(swapQuery.trim().toLowerCase()))
            const scopes = ['all', 'document', ...libraries.map(([id]) => id)]
            const moveFilter = (delta: 1 | -1) => {
              const at = Math.max(0, scopes.indexOf(swapSourceFilter))
              setSwapSourceFilter(scopes[(at + delta + scopes.length) % scopes.length] ?? 'all')
            }
            const scopeLabel = swapSourceFilter === 'all' ? (en ? 'All Libraries' : '全部资源库')
              : swapSourceFilter === 'document' ? (en ? 'Current Document' : '当前文档')
              : libraries.find(([id]) => id === swapSourceFilter)?.[1] ?? (en ? 'All Libraries' : '全部资源库')
            const searchHeader = (
              <div className="sketch-swap-menu-header">
                <span className="sketch-swap-scope" data-testid="sketch-swap-scope">{scopeLabel}</span>
                <input type="search"
                  data-sketch-swap-search="true"
                  aria-label={en ? 'Search components to swap' : '搜索可替换组件'}
                  placeholder={en ? 'Filter components…' : '搜索组件…'}
                  value={swapQuery} autoFocus
                  onChange={e => setSwapQuery(e.currentTarget.value)}
                  onKeyDown={event => {
                    const mod = event.metaKey || event.ctrlKey
                    if (!mod) return
                    if (!event.altKey && event.code === 'KeyF') {
                      event.preventDefault()
                      event.currentTarget.focus()
                      event.currentTarget.select()
                    } else if (event.ctrlKey && event.altKey && event.key === 'ArrowUp') {
                      event.preventDefault()
                      setSwapSourceFilter('all')
                    } else if (event.altKey && event.key === 'ArrowUp') {
                      event.preventDefault()
                      moveFilter(-1)
                    } else if (event.key === 'ArrowUp') {
                      event.preventDefault()
                      moveFilter(event.shiftKey ? -1 : 1)
                    }
                  }} />
                <label className="check-row sketch-swap-preserve-size">
                  <input type="checkbox" data-testid="sketch-swap-preserve-size"
                    checked={sketchPreserveInstanceSize}
                    onChange={event => interfacePreference.set({ sketchPreserveInstanceSize: event.currentTarget.checked })} />
                  <span>{en ? 'Preserve dimensions when replacing' : '替换时保留当前尺寸'}</span>
                </label>
                <button type="button" className="text-button" data-testid="sketch-swap-open-command-bar"
                  aria-label={en ? 'Open in Command Bar' : '在命令栏中打开'}
                  disabled={instanceLocked}
                  onClick={() => { if (!instanceLocked) requestSketchSelectionReplacement(editor, 'component') }}>
                  {en ? 'Open in Command Bar' : '在命令栏中打开'}
                </button>
              </div>
            )
            return <>
              <input type="search" className="sketch-instance-swap-search" data-testid="instance-swap-search"
                aria-label={en ? 'Search components to swap' : '搜索可替换组件'}
                placeholder={en ? 'Filter components…' : '搜索组件…'}
                value={swapQuery} onChange={e => setSwapQuery(e.currentTarget.value)} />
              <label className="sketch-instance-choice">
                <Orbit size={16}/><span className="component-source">{set?.name || source?.name || tr('主组件缺失')}</span>
                <ChevronDown size={12}/>
                <AppSelect
                  ariaLabel={tr('替换组件')}
                  value={target.instance.componentId}
                  disabled={instanceLocked}
                  minMenuWidth={220}
                  placeholder={swapSelectedLabel}
                  menuHeader={searchHeader}
                  options={sketchOptions.map(c => ({
                    value: c.id,
                    group: c.group,
                    label: <span className="sketch-swap-option">
                      <span className="sketch-swap-option-preview">
                        <SketchAssetPreview doc={d} item={{ id: c.id, name: c.name }} category="symbols"
                          icon={<Orbit size={12} aria-hidden="true" />} />
                      </span>
                      <span>{c.displayLabel}</span>
                    </span>,
                    triggerLabel: c.displayLabel,
                  }))}
                  onTriggerKeyDown={event => {
                    const mod = event.metaKey || event.ctrlKey
                    if (!mod) return
                    if (!event.altKey && event.code === 'KeyF') {
                      event.preventDefault()
                      document.querySelector<HTMLInputElement>('[data-sketch-swap-search="true"]')?.focus()
                    } else if (event.ctrlKey && event.altKey && event.key === 'ArrowUp') {
                      event.preventDefault()
                      setSwapSourceFilter('all')
                    } else if (event.altKey && event.key === 'ArrowUp') {
                      event.preventDefault()
                      moveFilter(-1)
                    } else if (event.key === 'ArrowUp') {
                      event.preventDefault()
                      moveFilter(event.shiftKey ? -1 : 1)
                    }
                  }}
                  onChange={(next) => { if (!instanceLocked) editor.swapInstance(target.id, next, sketchPreserveInstanceSize || inSketchStack(d, target.id, parents)) }}
                />
              </label>
            </>
          })() : (
            <div className="component-swap-field" data-testid="instance-swap-field">
              <span className="component-swap-label">{tr('替换组件')}</span>
              <AppSelect
                ariaLabel={tr('替换组件')}
                value={target.instance.componentId}
                disabled={instanceLocked}
                minMenuWidth={200}
                placeholder={swapSelectedLabel}
                menuHeader={swapSearch}
                options={filteredSwapOptions}
                onChange={(next) => { if (!instanceLocked) editor.swapInstance(target.id, next) }}
              />
            </div>
          )}
          {sketch && source && (readSketchSmartLayoutDirection(d, source) !== 'none' ||
            readSketchNodeBinding(d, source, 'sketchSmartLayout') !== undefined ||
            readSketchNodeBinding(d, source, 'sketchInferredGroupLayout') !== undefined) && (
            <button type="button" data-testid="sketch-size-instance-to-fit-content"
              disabled={instanceLocked}
              onClick={() => { if (!instanceLocked) editor.change('调整实例以适应内容', draft => {
                const instanceNode = draft.nodes[target.id]
                if (!instanceNode?.instance) return
                const master = draft.nodes[instanceNode.instance.componentId]
                if (!master) return
                const direction = readSketchSmartLayoutDirection(draft, master)
                const spec = smartLayoutDirections.find(entry => entry.id === direction)
                const raw = readSketchNodeBinding(draft, master, 'sketchSmartLayout')
                let axis = spec?.axis
                let anchor = spec?.anchor ?? 0
                if (raw) {
                  try {
                    const parsed = JSON.parse(raw) as { axis?: unknown; anchor?: unknown }
                    if (parsed.axis === 0 || parsed.axis === 1) axis = parsed.axis
                    if (parsed.anchor === 0 || parsed.anchor === 1 || parsed.anchor === 2) anchor = parsed.anchor
                  } catch { axis = spec?.axis; anchor = spec?.anchor ?? 0 }
                }
                const deltaWidth = instanceNode.width - master.width
                const deltaHeight = instanceNode.height - master.height
                instanceNode.width = master.width
                instanceNode.height = master.height
                if (axis === 0) {
                  if (anchor === 1) instanceNode.transform[4] += deltaWidth / 2
                  else if (anchor === 2) instanceNode.transform[4] += deltaWidth
                } else if (axis === 1) {
                  if (anchor === 1) instanceNode.transform[5] += deltaHeight / 2
                  else if (anchor === 2) instanceNode.transform[5] += deltaHeight
                }
                const root = instanceNode.instance.overrides.$root
                if (root) {
                  delete root.width
                  delete root.height
                  if (!Object.keys(root).length) delete instanceNode.instance.overrides.$root
                }
              }) }}>
              {en ? 'Size instance to fit content' : '调整实例以适应内容'}
            </button>
          )}
          {set && (sketch ? variantAxisOrder(d,set,source.component!.variants)
            : Object.keys(source.component!.variants)).map(axis => {
            const live = [...new Set(siblings.map(id => d.nodes[id].component!.variants[axis]))]
            const choices = sketch ? sketchVariantChoices(d,set,axis,live) : live
            const pair = live.length === 2 ? toggleVariantValues(choices) : undefined
            const label = locale === 'en' ? `Variant ${axis}` : `变体 ${axis}`
            const value = source.component!.variants[axis]
            return <div className="variant-axis-control" key={axis} data-testid={`variant-axis-control-${axis}`}>
              {pair ? <label className="sketch-variant-switch">
                {axis}<input type="checkbox" role="switch" checked={value===pair.on}
                  aria-label={label} disabled={instanceLocked} onChange={event=> {
                    if (!instanceLocked) editor.switchVariant(target.id,axis,event.currentTarget.checked ? pair.on : pair.off)
                  }}/>
              </label> : <label className="labeled-select">
                {axis}<AppSelect
                  ariaLabel={label}
                  value={value}
                  disabled={instanceLocked}
                  options={choices.filter(v => live.includes(v)).map(v => ({ value: v, label: v }))}
                  onChange={next => { if (!instanceLocked) editor.switchVariant(target.id, axis, next) }}
                  onDocumentHistory={sketch ? redo => {
                    if (!instanceLocked && !editor.state.busy && !editor.interactionActive) void dispatchEditorCommand(editor, redo ? 'redo' : 'undo')
                  } : undefined}
                />
              </label>}
              {!sketch && <VariantVariableBinding editor={editor} instanceId={target.id} axis={axis} disabled={instanceLocked} />}
            </div>
          })}
          {sketch && set && source && (() => {
            const variantMembersList = variantMembers(d, set)
            const defaultMember = variantMembersList.length ? d.nodes[variantMembersList[0]] : undefined
            const defaultComponent = defaultMember?.component
            if (!defaultComponent || defaultMember.id === source.id) return null
            return <button type="button" data-testid="sketch-reset-default-variant"
              aria-label={en ? 'Reset to default variant' : '重置为默认变体'}
              disabled={instanceLocked}
              onClick={() => {
                if (instanceLocked) return
                editor.change('重置为默认变体', draft => {
                  const sourceNode = draft.nodes[source.id]
                  if (!sourceNode?.component) return
                  for (const axis of Object.keys(sourceNode.component.variants)) {
                    const value = defaultComponent.variants[axis]
                    if (value === undefined) continue
                    switchComponentVariant(draft, target.id, axis, value,
                      en ? 'en' : 'zh-CN', sketchPreserveInstanceSize || inSketchStack(d, target.id, parents))
                  }
                })
              }}>
              {en ? 'Reset to default variant' : '重置为默认变体'}
            </button>
          })()}
          {Object.entries(sourceProps).filter(([, property]) => allowedProperty(property)).map(([id, p]) => (
            <div className="component-property" key={id}>
              <ValueInput
                label={locale === 'en' ? `Instance ${p.name}` : `实例 ${p.name}`}
                kind={p.kind}
                value={target.instance!.propertyValues[id] ?? p.defaultValue}
                components={masters}
                preferredValues={p.preferredValues}
                locale={locale}
                disabled={instanceLocked}
                onChange={(value) => { if (!instanceLocked) editor.setComponentProperty(target.id, id, value) }}
              />
            </div>
          ))}
          {exposedNestedInstances.length > 0 && (
            <div className="exposed-nested-instances" data-testid="exposed-nested-instances">
              <h4>{locale === 'en' ? 'Nested instances' : '暴露的嵌套实例'}</h4>
              {exposedNestedInstances.map(nested => {
                const nestedSource = d.nodes[nested.instance!.componentId]
                const nestedSet = nestedSource ? family(d, nestedSource.id) : undefined
                const nestedSiblings = nestedSet ? variantMembers(d, nestedSet) : []
                const nestedProps = nestedSource ? effectiveComponentProperties(d, nestedSource.id) : {}
                const nestedLocked = instanceLocked || isEffectivelyLocked(d, nested.id, parents) || nodeProtected(nested.id)
                return (
                  <div key={nested.id} className="exposed-nested-instance-group" data-testid={`exposed-nested-${nested.id}`}>
                    <strong>{nested.name}</strong>
                    {!sketch && nested.instance && <label className="labeled-select">
                      <span>{tr('替换组件')}</span>
                      <AppSelect
                        ariaLabel={`${nested.name} ${tr('替换组件')}`}
                        value={nested.instance.componentId}
                        disabled={nestedLocked}
                        options={masters.map(c => {
                          const ownerSet = family(d, c.id, parents)
                          return { value: c.id, label: ownerSet ? `${ownerSet.name} / ${c.name}` : c.name }
                        })}
                        onChange={next => { if (!nestedLocked) editor.swapInstance(nested.id, next) }}
                      />
                    </label>}
                    {nestedSet && nestedSource?.component && Object.keys(nestedSource.component.variants).map(axis => {
                      const live = [...new Set(nestedSiblings.map(id => d.nodes[id].component!.variants[axis]))]
                      const pair = live.length === 2 ? toggleVariantValues(live) : undefined
                      const val = nestedSource.component!.variants[axis]
                      const lbl = locale === 'en' ? `${nested.name} ${axis}` : `${nested.name} ${axis}`
                      return <div className="variant-axis-control" key={axis} data-testid={`nested-variant-axis-control-${nested.id}-${axis}`}>
                        {pair ? (
                          <label className="sketch-variant-switch">
                            {axis}
                            <input type="checkbox" role="switch" aria-label={lbl} checked={val === pair.on} disabled={nestedLocked}
                              onChange={ev => { if (!nestedLocked) editor.switchVariant(nested.id, axis, ev.currentTarget.checked ? pair.on : pair.off) }} />
                          </label>
                        ) : (
                          <label className="labeled-select">
                            {axis}
                            <AppSelect
                              ariaLabel={lbl}
                              value={val}
                              disabled={nestedLocked}
                              options={live.map(v => ({ value: v, label: v }))}
                              onChange={next => { if (!nestedLocked) editor.switchVariant(nested.id, axis, next) }}
                            />
                          </label>
                        )}
                        {!sketch && <VariantVariableBinding editor={editor} instanceId={nested.id} axis={axis} disabled={nestedLocked} />}
                      </div>
                    })}
                    {Object.entries(nestedProps).map(([propId, prop]) => (
                      <ValueInput
                        key={propId}
                        label={`${nested.name} · ${prop.name}`}
                        kind={prop.kind}
                        value={nested.instance!.propertyValues[propId] ?? prop.defaultValue}
                        components={masters}
                        preferredValues={prop.preferredValues}
                        locale={locale}
                        disabled={nestedLocked}
                        onChange={value => { if (!nestedLocked) editor.setComponentProperty(nested.id, propId, value) }}
                      />
                    ))}
                  </div>
                )
              })}
            </div>
          )}
          {sketch && source && (
            <SketchSymbolOverridesSection
              editor={editor}
              doc={d}
              instance={target}
              source={source}
              locale={locale}
              preserveSize={sketchPreserveInstanceSize}
              locked={instanceLocked}
              focusId={n.instanceOrigin && n.id !== target.id ? n.id : undefined}
            />
          )}
          {!sketch && (() => {
            const hasChanges = instanceHasChanges(d, target.id)
            const externalMaster = !!target.instance && isExternalLibraryComponent(d, target.instance.componentId)
            const pushLabel = ({ en: 'Push changes to main component', 'zh-CN': '将更改推送到主组件' })[locale]
            return <div className="component-actions">
              <button onClick={() => editor.goToMain(target.id)}>{tr('定位主组件')}</button>
              <button type="button" data-testid="push-instance-changes" disabled={!hasChanges || instanceLocked || externalMaster}
                onClick={() => { if (!instanceLocked) editor.change('将更改推送到主组件', d => { pushInstanceChanges(d, target.id) }) }}>{pushLabel}</button>
              <button disabled={!hasChanges || instanceLocked} onClick={() => { if (!instanceLocked) editor.resetInstance(n.id) }}>
                {tr(n.id === owner ? '重置全部覆盖' : '重置当前覆盖')}
              </button>
              <button disabled={instanceLocked} onClick={() => { if (!instanceLocked) editor.detachInstance(n.id) }}>
                {tr(n.instanceOrigin ? '分离最外层实例' : '分离实例')}
              </button>
            </div>
          })()}
        </>
      )}
      {definition && definition !== n.id && !n.instanceOrigin && (() => {
        const defProps = effectiveComponentProperties(d, definition)
        const compatibleProps = Object.entries(defProps).filter(([, p]) =>
          p.kind === 'boolean' || (p.kind === 'text' && n.kind === 'text') || (p.kind === 'instance-swap' && !!n.instance),
        )
        const bindCopy = { en: { label: 'Link to existing property', placeholder: 'Choose existing property…' }, 'zh-CN': { label: '绑定到已有组件属性', placeholder: '选择已有属性…' } }[locale]
        return <>
          <h4>{tr('公开组件属性')}</h4>
          {compatibleProps.length > 0 && (
            <label className="labeled-select">
              <span>{bindCopy.label}</span>
              <AppSelect
                triggerTestId="bind-existing-component-property"
                ariaLabel={bindCopy.label}
                value=""
                disabled={locked}
                placeholder={bindCopy.placeholder}
                options={[
                  { value: '', label: bindCopy.placeholder, disabled: true },
                  ...compatibleProps.map(([pid, prop]) => ({ value: pid, label: `${prop.name} (${prop.kind})` })),
                ]}
                onChange={propId => {
                  if (!propId || locked) return
                  editor.change('绑定组件属性', draft => { bindLayerToComponentProperty(draft, n.id, propId) })
                }}
              />
            </label>
          )}
          <input
            aria-label={tr('组件属性名')}
            placeholder={n.name}
            value={propertyName}
            disabled={locked}
            onChange={(e) => setPropertyName(e.target.value)}
          />
          <div className="component-actions">
            {n.kind === 'text' && (
              <button
                disabled={locked}
                onClick={() => { if (!locked) editor.exposeComponentProperty(n.id, 'text', propertyName || n.name) }}
              >
                {tr('公开文本')}
              </button>
            )}
            <button
              disabled={locked}
              onClick={() => {
                if (!locked) editor.exposeComponentProperty(n.id, 'boolean', propertyName || `显示${n.name}`)
              }}
            >
              {tr('公开显示开关')}
            </button>
            {n.instance && (
              <button
                disabled={locked}
                onClick={() => {
                  if (!locked) editor.exposeComponentProperty(
                    n.id,
                    'instance-swap',
                    propertyName || `替换${n.name}`,
                  )
                }}
              >
                {tr('公开实例替换')}
              </button>
            )}
          </div>
        </>
      })()}
    </section>
  )
}
