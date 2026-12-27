import { replacementSelection, replaceSketchSelection, sketchReplacementCandidates, type ReplaceSelection } from './sketch-replace-selection'
import { editInstanceOverride, effectiveComponentProperties, instanceOwner, swapInstance } from './components'
import { disabledOverrideFields } from './disabled-override-fields'
import { useEditorInteractionActive, useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { interfacePreference, useInterfacePreferences, type InterfaceLocale } from './interface-preference'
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

const REPLACE_DIALOG_COPY: Record<InterfaceLocale, {
  swapNestedLabel: string
  hideNestedLabel: string
  applyStyleLabel: string
  layerLocked: string
  protectedPage: string
  readOnly: string
  targetUnavailable: string
  selectionChanged: string
  replacementUnavailable: string
  finishEdit: string
  styleUnavailable: string
  disabledOverrideSymbol: string
  disabledOverrideProp: string
}> = {
  'zh-CN': {
    swapNestedLabel: '替换组件实例',
    hideNestedLabel: '隐藏嵌套组件',
    applyStyleLabel: '应用共享样式',
    layerLocked: '图层已锁定',
    protectedPage: '无法编辑受保护或只读页面。',
    readOnly: '当前文档为只读，无法替换。',
    targetUnavailable: '目标图层已不可用，请重新打开替换列表。',
    selectionChanged: '所选图层已变化，请重新打开替换列表。',
    replacementUnavailable: '此替换项已不可用。',
    finishEdit: '请先完成当前编辑。',
    styleUnavailable: '此样式已不可用。',
    disabledOverrideSymbol: '此嵌套组件已禁用覆盖',
    disabledOverrideProp: '此组件属性已禁用覆盖',
  },
  en: {
    swapNestedLabel: 'Replace Component Instance',
    hideNestedLabel: 'Hide Nested Component',
    applyStyleLabel: 'Apply Shared Style',
    layerLocked: 'Layer is locked.',
    protectedPage: 'Protected or read-only page cannot be edited.',
    readOnly: 'This document is read-only.',
    targetUnavailable: 'The target layer is no longer available. Reopen the replacement list.',
    selectionChanged: 'The selection changed. Reopen the replacement list.',
    replacementUnavailable: 'This replacement is unavailable.',
    finishEdit: 'Finish the current edit and try again.',
    styleUnavailable: 'The style is unavailable.',
    disabledOverrideSymbol: 'This symbol override is disabled',
    disabledOverrideProp: 'This component property is disabled for overrides',
  },
}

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
  const readOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const { doc, page, busy } = useEditorPanelSlice(
    editor,
    panel => ({ doc: panel.doc, page: panel.page, selection: panel.selection, busy: panel.busy }),
  )
  useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const en = locale === 'en'
  const copy = REPLACE_DIALOG_COPY[locale]
  const title = headings[target.kind][en ? 1 : 0]
  const category = replacementCategory(target.kind)
  const parents = editor.parentMap(doc)
  const targetNode = doc.nodes[target.id]
  let nested = !!targetNode?.instanceOrigin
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
  const [hideNested, setHideNested] = useState(() => nested && targetNode?.visible === false)
  const ownerId = nested ? instanceOwner(doc, target.id) : undefined
  const scope = createProtectedNodeScope(doc, parents)
  const staleSession = editor.sessionGeneration !== target.generation || page !== target.page
  const targetProtected = isProtectedPage(doc, target.page) ||
    (!!targetNode && protectedNodeReason(doc, target.id, scope) !== null) ||
    (!!ownerId && protectedNodeReason(doc, ownerId, scope) !== null)
  const targetLocked = !!targetNode && (
    isEffectivelyLocked(doc, target.id, parents) ||
    (!!ownerId && isEffectivelyLocked(doc, ownerId, parents))
  )
  const currentTarget = sketchReplacementTarget(editor)
  const targetMatchesSelection = !!currentTarget &&
    currentTarget.generation === target.generation &&
    currentTarget.page === target.page &&
    currentTarget.id === target.id &&
    currentTarget.kind === target.kind &&
    currentTarget.source === target.source
  const statusNotice = readOnly
    ? copy.readOnly
    : staleSession || !targetNode
      ? copy.targetUnavailable
      : targetProtected
        ? copy.protectedPage
        : targetLocked
          ? copy.layerLocked
          : busy || interactionActive
            ? copy.finishEdit
            : !targetMatchesSelection
              ? copy.selectionChanged
              : ''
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
    const activePrefs = interfacePreference.getSnapshot()
    const activeCopy = REPLACE_DIALOG_COPY[activePrefs.locale]
    if (!ownsTarget() || !commitPendingEdits(editor) || !ownsTarget())
      return activeCopy.selectionChanged
    if (target.kind === 'symbol' && nested) {
      if (!id && !hideNested) return activeCopy.replacementUnavailable
      const result = editor.change(id ? activeCopy.swapNestedLabel : activeCopy.hideNestedLabel, draft => {
        const draftParents = editor.parentMap(draft)
        const draftScope = createProtectedNodeScope(draft, draftParents)
        const owner = instanceOwner(draft, target.id)
        if (isProtectedPage(draft, target.page) || protectedNodeReason(draft, target.id, draftScope) !== null ||
            (owner && protectedNodeReason(draft, owner, draftScope) !== null)) {
          throw new Error(activeCopy.protectedPage)
        }
        if (isEffectivelyLocked(draft, target.id, draftParents) || (owner && isEffectivelyLocked(draft, owner, draftParents))) {
          throw new Error(activeCopy.layerLocked)
        }
        const prefs = interfacePreference.getSnapshot()
        const sketchMode = prefs.uiMode === 'sketch'
        if (sketchMode) {
          const disabled = disabledOverrideFields(draft, target.id, draftParents)
          if (id && disabled?.has('symbolID')) {
            throw new Error(activeCopy.disabledOverrideSymbol)
          }
          if (hideNested && (disabled?.has('isVisible') || disabled?.has('symbolID'))) {
            throw new Error(activeCopy.disabledOverrideProp)
          }
          if (!hideNested && draft.nodes[target.id]?.visible === false && disabled?.has('isVisible')) {
            throw new Error(activeCopy.disabledOverrideProp)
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
        return result.status === 'rejected' ? result.message : activeCopy.finishEdit
      return
    }
    const result = target.kind === 'symbol'
      ? editor.swapInstance(target.id, id, activePrefs.sketchPreserveInstanceSize)
      : editor.change(activeCopy.applyStyleLabel, draft => {
          const draftParents = allParents(draft)
          const draftScope = createProtectedNodeScope(draft, draftParents)
          if (isProtectedPage(draft, target.page) || protectedNodeReason(draft, target.id, draftScope) !== null) {
            throw new Error(activeCopy.protectedPage)
          }
          if (isEffectivelyLocked(draft, target.id, draftParents)) {
            throw new Error(activeCopy.layerLocked)
          }
          const style = draft.designSystem?.styles[id], node = draft.nodes[target.id]
          if (!style || style.kind !== target.kind || !node) throw new Error(activeCopy.styleUnavailable)
          if (style.kind === 'paint') applySketchLayerStyle(node, id, style, draft)
          else {
            applySketchTextStyle(draft, node, id, style)
            if (draft.schemaVersion < 4) draft.schemaVersion = 4
          }
        })
    if (result.status !== 'committed' && result.status !== 'unchanged')
      return result.status === 'rejected' ? result.message : activeCopy.finishEdit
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
    disableConfirm={Boolean(statusNotice)}
    footerControls={statusNotice ? <p role="alert">{statusNotice}</p> : undefined}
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
  const readOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const { doc, page, busy } = useEditorPanelSlice(
    editor,
    panel => ({ doc: panel.doc, page: panel.page, selection: panel.selection, busy: panel.busy }),
  )
  useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const en = locale === 'en'
  const copy = REPLACE_DIALOG_COPY[locale]
  const [allowDisabled, setAllowDisabled] = useState(false)
  const liveDoc = editor.authoredDocument
  const liveTarget: ReplaceSelection = { ...target, base: liveDoc }
  const parents = editor.parentMap(doc)
  const scope = createProtectedNodeScope(doc, parents)
  const staleSession = editor.sessionGeneration !== target.generation || page !== target.page
  const missingTarget = target.ids.some(id => !doc.nodes[id] || !liveDoc.nodes[id])
  const protectedTarget = isProtectedPage(doc, target.page) ||
    (!missingTarget && target.ids.some(id => protectedNodeReason(doc, id, scope) !== null))
  const lockedTarget = !missingTarget && target.ids.some(id => isEffectivelyLocked(doc, id, parents))
  const liveSelection = replacementSelection(editor, target.kind)
  const selectionMatches = !!liveSelection &&
    liveSelection.generation === target.generation &&
    liveSelection.page === target.page &&
    liveSelection.ids.length === target.ids.length &&
    liveSelection.ids.every((id, index) => id === target.ids[index])
  const statusNotice = readOnly
    ? copy.readOnly
    : staleSession || missingTarget
      ? copy.targetUnavailable
      : protectedTarget
        ? copy.protectedPage
        : lockedTarget
          ? copy.layerLocked
          : busy || interactionActive
            ? copy.finishEdit
            : !selectionMatches
              ? copy.selectionChanged
              : ''
  const category = target.kind === 'component' ? 'symbols' : target.kind === 'paint' ? 'layer' : 'text'
  const title = target.kind === 'paint' ? (en ? 'Replace Layer Style' : '替换图层样式')
    : target.kind === 'text' ? (en ? 'Replace Text Style' : '替换文字样式')
    : (en ? 'Replace with Component' : '替换为组件')
  const raw = missingTarget ? [] : sketchReplacementCandidates(liveTarget)
  const resolved = raw.map(item => {
    const owner = sketchAssetOwner(liveDoc, category, item.id)
    const disabled = !!owner && sketchLibraryDisabledForDocument(liveDoc, owner.id)
    return { ...item, owner, disabled }
  })
  const hiddenDisabled = resolved.some(item => item.disabled)
  const candidates = resolved.flatMap(item => {
    if (item.disabled && !allowDisabled) return []
    const variantInfo = target.kind === 'component' ? sketchAssetVariants(liveDoc, item.id) : undefined
    const variantCount = variantInfo && variantInfo.members.length > 1 ? variantInfo.members.length : undefined
    const sourceName = item.owner?.name
    return [{
      id: item.id,
      name: item.name,
      source: sourceName && item.disabled ? `${sourceName} · ${en ? 'Disabled' : '已停用'}` : sourceName,
      keywords: assetDescription(liveDoc, category, item.id),
      group: [sourceName ?? '', directory(item.name)].filter(Boolean).join('/'),
      ...(variantCount ? { variantCount } : {}),
      preview: <SketchAssetPreview doc={liveDoc} item={{ id: item.id, name: item.name }} category={category} icon={<span aria-hidden="true" />} />,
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
    doc={liveDoc} category={category}
    commandBarScope="components"
    candidates={candidates}
    disableConfirm={Boolean(statusNotice)}
    footerControls={statusNotice ? <p role="alert">{statusNotice}</p> : undefined}
    guidance={guidance}
    preserveSize={sketchPreserveInstanceSize}
    onPreserveSizeChange={target.kind === 'component' ? next => interfacePreference.set({ sketchPreserveInstanceSize: next }) : undefined}
    onChoose={id=>replaceSketchSelection(editor,liveTarget,id)} onClose={onClose}/>
}
