import type { Editor } from './engine'
import type { DesignDocument } from './model'
import { usePropertyText } from './property-interface-messages'
import { swatchMode, type Asset } from './sketch-assets'
import {
  createSketchSwatch,
  duplicateSketchSwatch,
  isLocalSketchColorVariable,
  setSketchColorModes,
  SKETCH_DARK_MODE,
  SKETCH_LIGHT_MODE,
  syncSketchSwatchTables,
} from './sketch-swatch'
import { validColor } from './color'
import { variableValue } from './design-system'
import { deleteVariable } from './variable-editing'

export type SketchAppearancePreview = 'auto' | 'light' | 'dark'

function isSketchColorCollectionId(id: string): boolean {
  return id === 'SketchColors' || id.endsWith('/SketchColors')
}

function isAdaptiveModes(modes: readonly string[] | undefined): boolean {
  return !!modes && modes.includes(SKETCH_LIGHT_MODE) && modes.includes(SKETCH_DARK_MODE)
}

export function adaptiveSketchColorCollections(doc: DesignDocument): string[] {
  const collections = doc.designSystem?.collections
  if (!collections) return []
  return Object.entries(collections)
    .filter(([id, col]) => isSketchColorCollectionId(id) && isAdaptiveModes(col.modes))
    .map(([id]) => id)
    .sort()
}

export function hasAdaptiveSketchColors(doc: DesignDocument): boolean {
  return adaptiveSketchColorCollections(doc).length > 0
}

export function currentSketchAppearancePreview(doc: DesignDocument): SketchAppearancePreview {
  const cols = adaptiveSketchColorCollections(doc)
  if (!cols.length) return 'auto'
  const active = doc.designSystem?.activeModes ?? {}
  if (cols.every(id => active[id] === SKETCH_DARK_MODE)) return 'dark'
  if (cols.every(id => active[id] === SKETCH_LIGHT_MODE)) return 'light'
  return 'auto'
}

export function setSketchAppearancePreview(editor: Editor, mode: SketchAppearancePreview): boolean {
  if (editor.interactionActive || editor.state.busy) return false
  const cols = adaptiveSketchColorCollections(editor.authoredDocument)
  if (!cols.length) return false
  if (mode !== 'auto' && mode !== 'light' && mode !== 'dark') return false
  const label = mode === 'dark' ? '切换深色外观预览' : mode === 'light' ? '切换浅色外观预览' : '重置自动外观预览'
  return (
    editor.change(label, draft => {
      const system = draft.designSystem
      if (!system) return
      for (const id of cols) {
        if (mode === 'auto') delete system.activeModes[id]
        else system.activeModes[id] = mode === 'dark' ? SKETCH_DARK_MODE : SKETCH_LIGHT_MODE
      }
    }).status === 'committed'
  )
}

export function SketchAppearancePreviewToggle({ editor, doc }: { editor: Editor; doc: DesignDocument }) {
  const { locale } = usePropertyText()
  const en = locale === 'en'
  if (!hasAdaptiveSketchColors(doc)) return null
  const current = currentSketchAppearancePreview(doc)
  const options: readonly { value: SketchAppearancePreview; label: string }[] = [
    { value: 'light', label: en ? 'Light' : '浅色' },
    { value: 'dark', label: en ? 'Dark' : '深色' },
    { value: 'auto', label: en ? 'Auto' : '自动' },
  ]
  return (
    <section
      data-property-section="sketch-appearance-preview"
      data-testid="sketch-appearance-preview"
      aria-label={en ? 'Appearance Preview' : '外观预览'}
    >
      <div className="sketch-appearance-preview-row" role="radiogroup" aria-label={en ? 'Appearance Preview' : '外观预览'}>
        <span className="sketch-appearance-preview-label">{en ? 'Appearance' : '外观预览'}</span>
        <div className="sketch-appearance-preview-segmented">
          {options.map(option => {
            const active = current === option.value
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                data-appearance-option={option.value}
                className={active ? 'active' : undefined}
                onClick={() => setSketchAppearancePreview(editor, option.value)}
              >
                {option.label}
              </button>
            )
          })}
        </div>
      </div>
    </section>
  )
}

export function localSwatches(doc: DesignDocument, rows: Asset[]) {
  const system = doc.designSystem
  const ids = system?.sketchContainers?.sketchSwatchVariables as Record<string, string> | undefined
  return (
    rows.length > 0 &&
    rows.every(({ id }) => {
      const variable = system?.variables[id]
      if (!system || !ids?.[id] || !isLocalSketchColorVariable(id, variable) || !variable) return false
      const collection = system.collections[variable.collection]
      if (!collection?.modes.length) return false
      if (swatchMode(doc, id)) return true
      const mode = system.activeModes[variable.collection] ?? collection.defaultMode
      const value = mode ? variable.values[mode] : undefined
      return !!value && typeof value === 'object' && typeof (value as { alias?: unknown }).alias === 'string'
    })
  )
}

/** Convert a local color collection (the native SketchColors collection by
 * default, or the selected imported color variable's collection) to adaptive
 * Light/Dark modes. Every existing local swatch receives both values. */
export function makeSketchColorsAdaptive(editor: Editor, doc: DesignDocument, variableId?: string) {
  if (editor.interactionActive || editor.state.busy || editor.authoredDocument !== doc) return false
  const variable = variableId ? doc.designSystem?.variables[variableId] : undefined
  const collectionId = variable && variableId && isLocalSketchColorVariable(variableId, variable)
    ? variable.collection
    : 'SketchColors'
  return editor.change('启用自适应颜色', draft => {
    setSketchColorModes(draft, [SKETCH_LIGHT_MODE, SKETCH_DARK_MODE], SKETCH_LIGHT_MODE, collectionId)
  }).status === 'committed'
}

/** Edit one mode column of a local adaptive color variable. */
export function setSketchColorModeValue(editor: Editor, doc: DesignDocument, id: string, mode: string, color: string) {
  if (editor.interactionActive || editor.state.busy || editor.authoredDocument !== doc) return false
  const system = doc.designSystem
  const variable = system?.variables[id]
  const collection = variable ? system?.collections[variable.collection] : undefined
  if (
    !variable ||
    !isLocalSketchColorVariable(id, variable) ||
    !collection?.modes.includes(mode) ||
    !validColor(color, !!doc.colorManagement)
  )
    return false
  return editor.change('编辑自适应颜色', draft => {
    const target = draft.designSystem?.variables[id]
    if (!target) return
    target.values[mode] = color
    syncSketchSwatchTables(draft)
  }).status === 'committed'
}

export function duplicateSwatches(editor: Editor, doc: DesignDocument, rows: Asset[]) {
  if (
    editor.interactionActive ||
    editor.state.busy ||
    editor.authoredDocument !== doc ||
    !localSwatches(doc, rows)
  )
    return false
  return (
    editor.change('创建颜色变量副本', draft => {
      const system = draft.designSystem!
      const names = new Set(Object.values(system.variables).map(v => v.name))
      for (const row of rows) {
        let i = 2
        while (names.has(row.name + ' ' + i)) i++
        const name = row.name + ' ' + i
        names.add(name)
        const source = system.variables[row.id]
        if (source && isLocalSketchColorVariable(row.id, source)) {
          const id = duplicateSketchSwatch(draft, row.id, name)
          if (row.keywords) system.variables[id].description = row.keywords
        } else {
          const id = createSketchSwatch(draft, name, row.color ?? '#000000')
          if (row.keywords) system.variables[id].description = row.keywords
        }
      }
    }).status === 'committed'
  )
}

export function removeSwatches(editor: Editor, doc: DesignDocument, rows: Asset[]) {
  if (
    editor.interactionActive ||
    editor.state.busy ||
    editor.authoredDocument !== doc ||
    !localSwatches(doc, rows)
  )
    return false
  const deleting = new Set(rows.map(a => a.id))
  // Refuse deletion if an unresolved native reference would dangle.
  const tables = doc.designSystem!.sketchContainers!
  for (const key of [
    'nodeMetadata',
    'sharedStyleFidelity',
    'foreignLayerStyles',
    'foreignTextStyles',
    'foreignSymbols',
  ]) {
    if (!tables[key]) continue
    const raw = JSON.stringify(tables[key]).toUpperCase()
    if (rows.some(({ id }) => raw.includes(id.toUpperCase()))) return false
  }
  return (
    editor.change('删除颜色变量', draft => {
      const system = draft.designSystem!
      const raw = system.sketchContainers!.sharedSwatches as { objects: { do_objectID: string }[] } | undefined
      const ids = system.sketchContainers!.sketchSwatchVariables as Record<string, string>
      const deletingWires = new Set([...deleting, ...rows.map(({ id }) => ids[id]).filter((wire): wire is string => !!wire)])
      if (raw) raw.objects = raw.objects.filter(row => !deleting.has(row?.do_objectID) && !deletingWires.has(row?.do_objectID))
      for (const node of Object.values(draft.nodes)) {
        if (node.instanceOrigin) continue
        for (const [path, id] of Object.entries(node.bindings ?? {})) {
          if (!deleting.has(id)) continue
          const match = /^(fills\.(\d+)|strokes\.(\d+)\.paint)\.color$/.exec(path)
          if (!match) continue
          const paint = match[2] === undefined ? node.strokes[+match[3]]?.paint : node.fills[+match[2]]
          if (paint?.kind !== 'solid') continue
          const variable = system.variables[id]
          const collection = system.collections[variable.collection]
          const mode = system.activeModes[variable.collection] ?? collection?.defaultMode ?? 'Default'
          let fallback: unknown
          try {
            fallback = variableValue(system, id, { ...system.activeModes, [variable.collection]: mode })
          } catch {
            fallback = variable.values[mode] ?? variable.values[collection?.defaultMode ?? 'Default'] ?? variable.values.Default
          }
          if (typeof fallback !== 'string' || !validColor(fallback, !!draft.colorManagement))
            throw new Error('无法解析颜色变量')
          paint.color = fallback
          delete node.bindings![path]
        }
      }
      // Atomic history rejects alias, prototype and unsupported override references.
      for (const id of deleting) {
        deleteVariable(draft, id)
        delete ids[id]
      }
      syncSketchSwatchTables(draft)
    }).status === 'committed'
  )
}
