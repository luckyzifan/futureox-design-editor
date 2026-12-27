import { replaceSketchSelection, sketchReplacementCandidates, type ReplaceSelection } from './sketch-replace-selection'
import { editInstanceOverride, effectiveComponentProperties, instanceOwner, swapInstance } from './components'
import { disabledOverrideFields } from './disabled-override-fields'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { applySketchLayerStyle } from './sketch-layer-style'
import { applySketchTextStyle } from './sketch-text-style'
import { sketchReplacementTarget, type SketchReplacementTarget } from './sketch-replacement-target'
export { sketchReplacementTarget, type SketchReplacementTarget }
import { sketchAssetVariants, sketchComponentEntries } from './sketch-variants'
import { assetDescription, directory } from './sketch-assets'
import { SketchAssetPicker, type SketchAssetPickerGuidance } from './SketchAssetPicker'
import { SketchAssetPreview } from './SketchAssetPreview'
import { allSketchLibraries, sketchAssetOwner, sketchLibraryDisabledForDocument } from './sketch-library-external'
import { sketchLibraryRegistryRevision, subscribeSketchLibraryRegistry } from './sketch-library-registry'
import { requestSettingsSection } from './settings-section'
import { useState, useSyncExternalStore } from 'react'

const headings = {
  symbol: ['替换组件', 'Replace Component'],
  text: ['替换文字样式', 'Replace Text Style'],
  paint: ['替换图层样式', 'Replace Layer Style'],
} as const

function replacementCategory(kind: SketchReplacementTarget['kind']) {
  return kind === 'symbol' ? 'symbols' as const : kind === 'paint' ? 'layer' as const : 'text' as const
}

function previewCategory(kind: SketchReplacementTarget['kind']) {
  return kind === 'symbol' ? 'symbols' as const : kind === 'paint' ? 'layer' as const : 'text' as const
}

export function SketchReplacementDialog({ editor, target, onClose }: {
  editor: Editor
  target: SketchReplacementTarget
  onClose: () => void
}) {
  const { locale, sketchPreserveInstanceSize } = useInterfacePreferences()
  useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const en = locale === 'en'
  const title = headings[target.kind][en ? 1 : 0]
  const { doc } = editor.state
  const category = replacementCategory(target.kind)
  const parents = editor.parentMap()
  let nested = !!doc.nodes[target.id]?.instanceOrigin
  if (!nested && target.kind === 'symbol') {
    let current = parents.get(target.id)
    for (let depth = 0; current && depth < 128; depth++) {
      const parent = doc.nodes[current]
      if (!parent) break
      if (parent.instance || parent.instanceOrigin) {
        nested = true
        break
      }
      current = parents.get(current)
    }
  }
  const [allowDisabled, setAllowDisabled] = useState(false)
  const [hideNested, setHideNested] = useState(() => nested && doc.nodes[target.id]?.visible === false)
  const ownerOf = (id: string, kind: SketchReplacementTarget['kind']) =>
    sketchAssetOwner(doc, replacementCategory(kind), id)
  const raw = target.kind === 'symbol'
    ? sketchComponentEntries(doc, target.source)
    : Object.entries(doc.designSystem?.styles || {}).filter(([, style]) => style.kind === target.kind)
        .map(([id, { name }]) => ({ id, name }))
  const targetOwner = ownerOf(target.source, target.kind)
  const targetOwnerId = targetOwner?.id.toLowerCase()
  const targetLibraryKnown = !targetOwnerId || allSketchLibraries(doc).some(lib => lib.id.toLowerCase() === targetOwnerId)
  const targetMissing = target.kind === 'symbol'
    ? !doc.nodes[target.source]?.component || !targetLibraryKnown
    : !doc.designSystem?.styles[target.source] || !targetLibraryKnown
  const targetDisabled = !!targetOwner && sketchLibraryDisabledForDocument(doc, targetOwner.id)
  const resolved = raw.flatMap(item => {
    if (item.id === target.source) return []
    const owner = ownerOf(item.id, target.kind)
    const disabled = !!owner && sketchLibraryDisabledForDocument(doc, owner.id)
    return [{ ...item, owner, disabled }]
  })
  const hiddenDisabled = resolved.some(item => item.disabled)
  const candidates = resolved.flatMap(item => {
    if (item.disabled && !allowDisabled) return []
    const variantInfo = target.kind === 'symbol' ? sketchAssetVariants(doc, item.id) : undefined
    const variantCount = variantInfo && variantInfo.members.length > 1 ? variantInfo.members.length : undefined
    const sourceName = item.owner?.name
    return [{
      id: item.id,
      name: item.name,
      source: sourceName && item.disabled ? `${sourceName} · ${en ? 'Disabled' : '已停用'}` : sourceName,
      keywords: `${assetDescription(doc, target.kind === 'symbol' ? 'symbols' : target.kind === 'paint' ? 'layer' : 'text', item.id)} ${item.name}`,
      group: [sourceName ?? '', directory(item.name)].filter(Boolean).join('/'),
      ...(variantCount ? { variantCount } : {}),
      preview: <SketchAssetPreview doc={doc} item={{ id: item.id, name: item.name }} category={previewCategory(target.kind)} icon={<span aria-hidden="true" />} />,
    }]
  })
  const ownsTarget = () => {
    if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
    if (isProtectedPage(editor.state.doc, target.page)) return false
    const current = sketchReplacementTarget(editor)
    return current?.generation === target.generation && current.page === target.page &&
      current.id === target.id && current.kind === target.kind && current.source === target.source
  }
  const replace = (id: string) => {
    if (!ownsTarget() || !commitPendingEdits(editor) || !ownsTarget())
      return en ? 'The selection changed. Reopen the replacement list.' : '所选图层已变化，请重新打开替换列表。'
    if (target.kind === 'symbol' && nested) {
      if (!id && !hideNested) return en ? 'This replacement is unavailable.' : '此替换项已不可用。'
      const result = editor.change(id ? '替换组件实例' : '隐藏嵌套组件', draft => {
        const draftParents = editor.parentMap(draft)
        const draftScope = createProtectedNodeScope(draft, draftParents)
        const owner = instanceOwner(draft, target.id)
        if (isProtectedPage(draft, target.page) || protectedNodeReason(draft, target.id, draftScope) !== null ||
            (owner && protectedNodeReason(draft, owner, draftScope) !== null)) {
          throw new Error(en ? 'Protected or read-only page cannot be edited.' : '无法编辑受保护或只读页面。')
        }
        if (isEffectivelyLocked(draft, target.id, draftParents) || (owner && isEffectivelyLocked(draft, owner, draftParents))) {
          throw new Error('图层已锁定')
        }
        const prefs = interfacePreference.getSnapshot()
        const isEn = prefs.locale === 'en'
        const sketchMode = prefs.uiMode === 'sketch'
        if (sketchMode) {
          const disabled = disabledOverrideFields(draft, target.id, draftParents)
          if (id && disabled?.has('symbolID')) {
            throw new Error(isEn ? 'This symbol override is disabled' : '此嵌套组件已禁用覆盖')
          }
          if (hideNested && (disabled?.has('isVisible') || disabled?.has('symbolID'))) {
            throw new Error(isEn ? 'This component property is disabled for overrides' : '此组件属性已禁用覆盖')
          }
          if (!hideNested && draft.nodes[target.id]?.visible === false && disabled?.has('isVisible')) {
            throw new Error(isEn ? 'This component property is disabled for overrides' : '此组件属性已禁用覆盖')
          }
        }
        const wasVisible = draft.nodes[target.id]?.visible !== false
        if (id) {
          swapInstance(
            draft,
            target.id,
            id,
            sketchMode ? prefs.locale : undefined,
            sketchMode ? prefs.sketchPreserveInstanceSize : undefined,
          )
        }
        const current = draft.nodes[target.id]
        if (!current) return
        if (hideNested) {
          current.visible = false
          if (current.instanceOrigin && !wasVisible) {
            const origin = current.instanceOrigin
            const ownerNode = draft.nodes[origin.owner]
            const ownerCompId = ownerNode?.instance?.componentId
            const hasBooleanProp = ownerCompId
              ? Object.values(effectiveComponentProperties(draft, ownerCompId, draftParents))
                  .some(prop => prop.kind === 'boolean' && (prop.targetKey === origin.key || prop.alsoTargets?.includes(origin.key)))
              : false
            if (!hasBooleanProp) {
              editInstanceOverride(draft, target.id, fields => { fields.visible = false })
            }
          }
        } else if (!wasVisible) {
          current.visible = true
          if (current.instanceOrigin) {
            editInstanceOverride(draft, target.id, fields => { delete fields.visible })
          }
        }
      })
      if (result.status !== 'committed' && result.status !== 'unchanged')
        return result.status === 'rejected' ? result.message : en ? 'Finish the current edit and try again.' : '请先完成当前编辑。'
      return
    }
    const result = target.kind === 'symbol'
      ? editor.swapInstance(target.id, id, interfacePreference.getSnapshot().sketchPreserveInstanceSize)
      : editor.change('应用共享样式', draft => {
          const draftParents = allParents(draft)
          const draftScope = createProtectedNodeScope(draft, draftParents)
          if (isProtectedPage(draft, target.page) || protectedNodeReason(draft, target.id, draftScope) !== null) {
            throw new Error(en ? 'Protected or read-only page cannot be edited.' : '无法编辑受保护或只读页面。')
          }
          if (isEffectivelyLocked(draft, target.id, draftParents)) {
            throw new Error('图层已锁定')
          }
          const style = draft.designSystem?.styles[id], node = draft.nodes[target.id]
          if (!style || style.kind !== target.kind || !node) throw new Error(en ? 'The style is unavailable.' : '此样式已不可用。')
          if (style.kind === 'paint') applySketchLayerStyle(node, id, style, draft)
          else {
            applySketchTextStyle(draft, node, id, style)
            if (draft.schemaVersion < 4) draft.schemaVersion = 4
          }
        })
    if (result.status !== 'committed' && result.status !== 'unchanged')
      return result.status === 'rejected' ? result.message : en ? 'Finish the current edit and try again.' : '请先完成当前编辑。'
  }
  const showGuidance = !allowDisabled && (targetDisabled || targetMissing || hiddenDisabled)
  const guidance: SketchAssetPickerGuidance | undefined = showGuidance ? {
    kind: targetMissing && !targetDisabled ? 'missing' : 'disabled',
    message: targetOwner && (targetDisabled || targetMissing)
      ? (targetMissing
          ? (en ? `The source library “${targetOwner.name}” is missing.` : `来源组件库“${targetOwner.name}”缺失。`)
          : (en ? `The source library “${targetOwner.name}” is disabled for this document.` : `来源组件库“${targetOwner.name}”已在此文档中停用。`))
      : (en ? 'Some replacements are hidden because their library is disabled or missing.' : '部分替换项已隐藏，因为其组件库已停用或缺失。'),
    allowLabel: en ? 'Replace anyway' : '仍然替换',
    settingsLabel: en ? 'Open settings' : '打开设置',
    onAllow: () => setAllowDisabled(true),
    onOpenSettings: () => { requestSettingsSection('libraries'); onClose() },
  } : undefined
  return <SketchAssetPicker title={title} searchLabel={en ? 'Search replacements' : '搜索替换项'}
    emptyLabel={en ? 'No replacements found' : '没有匹配的替换项'} confirmLabel={en ? 'Replace' : '替换'}
    doc={doc} category={category}
    commandBarScope="components"
    candidates={candidates} onChoose={replace} onClose={onClose}
    guidance={guidance}
    preserveSize={sketchPreserveInstanceSize}
    onPreserveSizeChange={target.kind === 'symbol' && !nested
      ? next => interfacePreference.set({ sketchPreserveInstanceSize: next })
      : undefined}
    hideNested={hideNested}
    onHideNestedChange={target.kind === 'symbol' && nested ? setHideNested : undefined}
  />
}

/** Explicit Layer/context menu actions also accept unlinked regular layers.
 * The contextual Option-Command-R path above remains unchanged. */
export function SketchSelectionReplacementDialog({ editor, target, onClose }: {
  editor: Editor
  target: ReplaceSelection
  onClose: () => void
}) {
  const { locale, sketchPreserveInstanceSize } = useInterfacePreferences()
  useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const en = locale === 'en'
  const [allowDisabled, setAllowDisabled] = useState(false)
  const category = target.kind === 'component' ? 'symbols' : target.kind === 'paint' ? 'layer' : 'text'
  const title = target.kind === 'paint' ? (en ? 'Replace Layer Style' : '替换图层样式')
    : target.kind === 'text' ? (en ? 'Replace Text Style' : '替换文字样式')
    : (en ? 'Replace with Component' : '替换为组件')
  const raw = sketchReplacementCandidates(target)
  const resolved = raw.map(item => {
    const owner = sketchAssetOwner(target.base, category, item.id)
    const disabled = !!owner && sketchLibraryDisabledForDocument(target.base, owner.id)
    return { ...item, owner, disabled }
  })
  const hiddenDisabled = resolved.some(item => item.disabled)
  const candidates = resolved.flatMap(item => {
    if (item.disabled && !allowDisabled) return []
    const variantInfo = target.kind === 'component' ? sketchAssetVariants(target.base, item.id) : undefined
    const variantCount = variantInfo && variantInfo.members.length > 1 ? variantInfo.members.length : undefined
    const sourceName = item.owner?.name
    return [{
      id: item.id,
      name: item.name,
      source: sourceName && item.disabled ? `${sourceName} · ${en ? 'Disabled' : '已停用'}` : sourceName,
      keywords: assetDescription(target.base, category, item.id),
      group: [sourceName ?? '', directory(item.name)].filter(Boolean).join('/'),
      ...(variantCount ? { variantCount } : {}),
      preview: <SketchAssetPreview doc={target.base} item={{ id: item.id, name: item.name }} category={category} icon={<span aria-hidden="true" />} />,
    }]
  })
  const guidance: SketchAssetPickerGuidance | undefined = hiddenDisabled && !allowDisabled ? {
    kind: 'disabled',
    message: en ? 'Some replacements are hidden because their library is disabled or missing.' : '部分替换项已隐藏，因为其组件库已停用或缺失。',
    allowLabel: en ? 'Replace anyway' : '仍然替换',
    settingsLabel: en ? 'Open settings' : '打开设置',
    onAllow: () => setAllowDisabled(true),
    onOpenSettings: () => { requestSettingsSection('libraries'); onClose() },
  } : undefined
  return <SketchAssetPicker title={title} searchLabel={en?'Search replacements':'搜索替换项'}
    emptyLabel={en?'No replacements found':'没有匹配的替换项'} confirmLabel={en?'Replace':'替换'}
    doc={target.base} category={category}
    commandBarScope="components"
    candidates={candidates}
    guidance={guidance}
    preserveSize={sketchPreserveInstanceSize}
    onPreserveSizeChange={target.kind === 'component' ? next => interfacePreference.set({ sketchPreserveInstanceSize: next }) : undefined}
    onChoose={id=>replaceSketchSelection(editor,target,id)} onClose={onClose}/>
}
