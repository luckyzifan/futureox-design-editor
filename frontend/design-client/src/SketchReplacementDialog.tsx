import { replaceSketchSelection, sketchReplacementCandidates, type ReplaceSelection } from './sketch-replace-selection'
import type { Editor } from './engine'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { commitPendingEdits } from './pending-edits'
import { interactivePath } from './selection-hierarchy'
import { applySketchLayerStyle } from './sketch-layer-style'
import { sketchComponentEntries } from './sketch-variants'
import { assetDescription } from './sketch-assets'
import { SketchAssetPicker } from './SketchAssetPicker'
import { sketchLibraryDisabled, sketchLibraryName } from './sketch-library-external'

export type SketchReplacementTarget = {
  id: string
  kind: 'symbol' | 'text' | 'paint'
  source: string
  page: string
  generation: number
}

export function sketchReplacementTarget(editor: Editor): SketchReplacementTarget | undefined {
  const { doc, page, selection } = editor.state
  if (selection.length !== 1) return
  const id = selection[0], node = doc.nodes[id]
  if (!node || !interactivePath(doc, page, id, false, editor.parentMap()).length) return
  const selectionOwner = { id, page, generation: editor.sessionGeneration }
  if (node.instance) return { ...selectionOwner, kind: 'symbol', source: node.instance.componentId }
  if (node.instanceOrigin || node.kind === 'frame') return
  const text = node.styleRefs?.textStyle
  if (node.kind === 'text' && text && doc.designSystem?.styles[text]?.kind === 'text')
    return { ...selectionOwner, kind: 'text', source: text }
  const paint = node.styleRefs?.fills
  if (paint && doc.designSystem?.styles[paint]?.kind === 'paint')
    return { ...selectionOwner, kind: 'paint', source: paint }
}

const headings = {
  symbol: ['替换组件', 'Replace Component'],
  text: ['替换文字样式', 'Replace Text Style'],
  paint: ['替换图层样式', 'Replace Layer Style'],
} as const

export function SketchReplacementDialog({ editor, target, onClose }: {
  editor: Editor
  target: SketchReplacementTarget
  onClose: () => void
}) {
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'
  const title = headings[target.kind][en ? 1 : 0]
  const { doc } = editor.state
  const ownerOf = (id: string, kind: SketchReplacementTarget['kind']) => {
    const installedStyles = doc.designSystem?.sketchContainers?.sketchInstalledStyles as Record<string, string> | undefined
    for (const [libId, library] of Object.entries(doc.designSystem?.libraries ?? {})) {
      if (kind === 'symbol') {
        if (library.componentIds.includes(id) || Object.values(library.nodeMap).includes(id)) return libId
      } else if (id.startsWith(`${libId}/`) || installedStyles?.[id] === libId) return libId
    }
    const slash = id.indexOf('/')
    if (slash > 0 && /^[0-9a-f-]{36}$/i.test(id.slice(0, slash))) return id.slice(0, slash)
    return undefined
  }
  const visible = (id: string, kind: SketchReplacementTarget['kind']) => {
    const owner = ownerOf(id, kind)
    return !owner || !sketchLibraryDisabled(owner)
  }
  const candidates = target.kind === 'symbol'
    ? sketchComponentEntries(doc, target.source).filter(item => visible(item.id, 'symbol'))
      .map(item => ({ ...item, source: sketchLibraryName(doc, ownerOf(item.id, 'symbol') ?? '') || undefined }))
    : Object.entries(doc.designSystem?.styles || {}).filter(([id, style]) => style.kind === target.kind && visible(id, target.kind))
      .map(([id, { name }]) => ({ id, name, source: sketchLibraryName(doc, ownerOf(id, target.kind) ?? '') || undefined }))
  const ownsTarget = () => {
    if (editor.state.busy || editor.interactionActive) return false
    const current = sketchReplacementTarget(editor)
    return current?.generation === target.generation && current.page === target.page &&
      current.id === target.id && current.kind === target.kind && current.source === target.source
  }
  const replace = (id: string) => {
    if (!ownsTarget() || !commitPendingEdits(editor) || !ownsTarget())
      return en ? 'The selection changed. Reopen the replacement list.' : '所选图层已变化，请重新打开替换列表。'
    const result = target.kind === 'symbol'
      ? editor.swapInstance(target.id, id,interfacePreference.getSnapshot().sketchPreserveInstanceSize)
      : editor.change('应用共享样式', draft => {
          const style = draft.designSystem?.styles[id], node = draft.nodes[target.id]
          if (!style || style.kind !== target.kind) throw new Error(en ? 'The style is unavailable.' : '此样式已不可用。')
          if (style.kind === 'paint') applySketchLayerStyle(node, id, style, draft)
          else node.styleRefs = { ...node.styleRefs, textStyle: id }
        })
    if (result.status !== 'committed' && result.status !== 'unchanged')
      return result.status === 'rejected' ? result.message : en ? 'Finish the current edit and try again.' : '请先完成当前编辑。'
  }

  const category = target.kind === 'symbol' ? 'symbols' : target.kind === 'paint' ? 'layer' : 'text'
  return <SketchAssetPicker title={title} searchLabel={en ? 'Search replacements' : '搜索替换项'}
    emptyLabel={en ? 'No replacements found' : '没有匹配的替换项'} confirmLabel={en ? 'Replace' : '替换'}
    doc={doc} category={category}
    candidates={candidates.filter(({ id }) => id !== target.source).map(item=>({...item,
      keywords:assetDescription(doc, category, item.id),
    }))} onChoose={replace} onClose={onClose} />
}

/** Explicit Layer/context menu actions also accept unlinked regular layers.
 * The contextual Option-Command-R path above remains unchanged. */
export function SketchSelectionReplacementDialog({editor,target,onClose}:{
  editor:Editor;target:ReplaceSelection;onClose:()=>void
}) {
  const en=useInterfacePreferences().locale==='en'
  const title=target.kind==='paint' ? (en?'Replace Layer Style':'替换图层样式')
    : target.kind==='text' ? (en?'Replace Text Style':'替换文字样式')
    : (en?'Replace with Component':'替换为组件')
  const category = target.kind==='paint' ? 'layer' : target.kind==='text' ? 'text' : 'symbols'
  return <SketchAssetPicker title={title} searchLabel={en?'Search replacements':'搜索替换项'}
    emptyLabel={en?'No replacements found':'没有匹配的替换项'} confirmLabel={en?'Replace':'替换'}
    doc={target.base} category={category}
    candidates={sketchReplacementCandidates(target).map(item=>({...item,
      keywords:assetDescription(target.base,category,item.id),
    }))}
    onChoose={id=>replaceSketchSelection(editor,target,id)} onClose={onClose}/>
}
