import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import type { DesignNode } from './model'
import { interfacePreference } from './interface-preference'
import { isNodeOnProtectedPage } from './protected-page-guard'
import { isEffectivelyLocked } from './layer-lock'
import { commitPendingEdits } from './pending-edits'
import { usePropertyText } from './property-interface-messages'
import { sketchSourceOverrideInventory, writeSketchSourceOverrides } from './sketch-source-overrides'

const fields: Record<string, readonly [string, string]> = {
  stringValue: ['文字内容', 'Text'], textStyle: ['文字样式', 'Text style'],
  layerStyle: ['图层样式', 'Layer style'], symbolID: ['组件', 'Component'],
  isVisible: ['可见性', 'Visibility'], image: ['图像', 'Image'],
  fillColor: ['填充颜色', 'Fill color'], tintColor: ['色调', 'Tint'],
  flowDestination: ['热区目标', 'Hotspot destination'],
}

export function SketchSourceOverrideSettings({ editor, sources }: { editor: Editor; sources: DesignNode[] }) {
  const { locale } = usePropertyText(), en = locale === 'en'
  const readOnly = useEditorReadOnly(editor)
  const document = editor.state.doc
  const inventories = sources.map(source => sketchSourceOverrideInventory(document, source))
  const first = inventories[0]
  if (!first) return null
  // Duplicate display paths have no unambiguous counterpart across sources.
  const indices = inventories.map(inventory => {
    const result = new Map<string, (typeof first.rows)[number] | null>()
    for (const row of inventory?.rows ?? []) result.set(row.key, result.has(row.key) ? null : row)
    return result
  })
  const common = first.rows.flatMap(row => {
    if (sources.length === 1) return [{ row, cells: [row] }]
    const matches = indices.map(index => index.get(row.key))
    return matches.every(cell => cell != null) ? [{ row, cells: matches }] : []
  })
  if (!common.length) return null
  const parents = editor.parentMap(document)
  const disabled = readOnly || editor.readOnly || editor.state.busy || editor.interactionActive ||
    sources.some(source => isEffectivelyLocked(document, source.id, parents) || isNodeOnProtectedPage(document, source.id, parents))
  const cells = common.flatMap(entry => entry.cells)
  const apply = (enabled: boolean, chosen = common) => {
    if (disabled || editor.readOnly || !commitPendingEdits(editor) || editor.readOnly || editor.state.doc !== document ||
        interfacePreference.getSnapshot().uiMode !== 'sketch' ||
        sources.length !== editor.state.selection.length ||
        sources.some(source => !editor.state.selection.includes(source.id))) return
    const bySource = new Map(sources.flatMap((source, index) => {
      const inventory = inventories[index]!
      const indices = new Set(chosen.map(entry => entry.cells[index].at))
      const entries = inventory.entries.map((entry, i) => indices.has(i) && entry.canOverride !== enabled
        ? { ...entry, canOverride: enabled } : entry)
      return entries.some((entry, i) => entry !== inventory.entries[i]) ? [[source.id, entries] as const] : []
    }))
    if (bySource.size) editor.updateProperties([...bySource.keys()], (source, draft) =>
      writeSketchSourceOverrides(draft, source, bySource.get(source.id)!), enabled ? '允许组件覆盖' : '禁用组件覆盖')
  }
  const title = en ? 'Allow Overrides' : '允许覆盖'
  return <section className="sketch-source-override-settings" aria-label={title}>
    <h3>{title}</h3>
    <div className="component-actions">
      <button type="button" disabled={disabled || cells.every(row => row.enabled)} onClick={() => apply(true)}>
        {en ? 'Enable All' : '全部启用'}
      </button>
      <button type="button" disabled={disabled || cells.every(row => !row.enabled)} onClick={() => apply(false)}>
        {en ? 'Disable All' : '全部禁用'}
      </button>
    </div>
    {common.map(entry => {
      const { row } = entry
      const checked = entry.cells.every(cell => cell.enabled)
      const mixed = !checked && entry.cells.some(cell => cell.enabled)
      const label = [row.name, fields[row.field]?.[en ? 1 : 0] ?? row.field].filter(Boolean).join(' · ')
      return <label key={row.at} className="check-row">
        <input type="checkbox" checked={checked} disabled={disabled} aria-checked={mixed ? 'mixed' : checked}
          ref={input => { if (input) input.indeterminate = mixed }}
          onChange={event => apply(event.currentTarget.checked, [entry])} />{label}
      </label>
    })}
  </section>
}
