import type { Editor } from './engine'
import type { DesignDocument } from './model'
import { swatchMode, type Asset } from './sketch-assets'
import { createSketchSwatch } from './sketch-swatch'
import { deleteVariable } from './variable-editing'

export function localSwatches(doc: DesignDocument, rows: Asset[]) {
  const system = doc.designSystem
  const ids = system?.sketchContainers?.sketchSwatchVariables as Record<string, string> | undefined
  return (
    rows.length > 0 &&
    rows.every(
      ({ id }) =>
        ids?.[id] === id &&
        swatchMode(doc, id) === 'Default' &&
        system?.variables[id].collection === 'SketchColors' &&
        system.collections.SketchColors.modes.length === 1,
    )
  )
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
      const names = new Set(Object.values(draft.designSystem!.variables).map(v => v.name))
      for (const row of rows) {
        let i = 2
        while (names.has(row.name + ' ' + i)) i++
        const name = row.name + ' ' + i
        names.add(name)
        const id = createSketchSwatch(draft, name, row.color!)
        if (row.keywords) draft.designSystem!.variables[id].description = row.keywords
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
      if (raw) raw.objects = raw.objects.filter(row => !deleting.has(row?.do_objectID))
      const ids = system.sketchContainers!.sketchSwatchVariables as Record<string, string>
      for (const node of Object.values(draft.nodes)) {
        if (node.instanceOrigin) continue
        for (const [path, id] of Object.entries(node.bindings ?? {})) {
          if (!deleting.has(id)) continue
          const match = /^(fills\.(\d+)|strokes\.(\d+)\.paint)\.color$/.exec(path)
          if (!match) continue
          const paint = match[2] === undefined ? node.strokes[+match[3]]?.paint : node.fills[+match[2]]
          if (paint?.kind !== 'solid') continue
          paint.color = String(system.variables[id].values.Default)
          delete node.bindings![path]
        }
      }
      // Atomic history rejects alias, prototype and unsupported override references.
      for (const id of deleting) {
        deleteVariable(draft, id)
        delete ids[id]
      }
    }).status === 'committed'
  )
}
