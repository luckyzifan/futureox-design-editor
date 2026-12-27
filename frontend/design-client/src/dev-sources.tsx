import { useSyncExternalStore } from 'react'
import { assetLink } from './sketch-library-links'
import { commitPendingEdits } from './pending-edits'
import { owningPageId } from './protected-page-guard'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { isSketchTextStyleOverridden } from './sketch-text-style'
import { variantMembers, variantOwner } from './sketch-variants'
import { componentSourceId } from './component-navigation'
import type { ParentMap } from './geometry'
import type { DesignDocument, DesignNode } from './model'

type CopyPlain = (text: string, label: string) => Promise<void>

export function DevComponentSources({ editor, document, node, parents, en, onCopy }: {
  editor: import('./engine').Editor
  document: DesignDocument
  node: DesignNode
  parents: ParentMap
  en: boolean
  onCopy: CopyPlain
}) {
  const navBusy = useSyncExternalStore(
    editor.subscribe ?? (() => () => {}),
    () => !!(editor.state?.busy || editor.interactionActive),
    () => false,
  )
  const sourceId = componentSourceId(document, node.id, parents)
  const sourceNode = sourceId ? document.nodes[sourceId] : undefined
  const targetId = sourceId ?? (node.component ? node.id : undefined)
  const family = targetId ? variantOwner(document, targetId, parents) : undefined
  const members = family?.componentSet ? variantMembers(document, family) : []
  if (!sourceNode && !node.component && !node.componentSet && !family) return null
  const symbolId = sourceNode?.id ?? targetId ?? family?.id ?? (node.componentSet ? node.id : '')
  const linked = symbolId ? assetLink(document, 'symbols', symbolId) : undefined
  const symbolPageId = symbolId ? owningPageId(document, symbolId, parents) : undefined
  const libraryByMembership = symbolId
    ? Object.entries(document.designSystem?.libraries ?? {}).find(([, library]) =>
        (Array.isArray(library.componentIds) && library.componentIds.includes(symbolId)) ||
        Object.values(library.nodeMap ?? {}).includes(symbolId) ||
        (!!symbolPageId && library.pageId === symbolPageId),
      )?.[0]
    : undefined
  const libraryId = linked?.library ?? readSketchNodeBinding(document, sourceNode ?? node, 'sketchForeignLibraryID') ?? libraryByMembership
  const libraryName = libraryId
    ? document.designSystem?.libraries[libraryId]?.name ?? libraryId
    : (en ? 'Current document' : '当前文档')
  const variants = members.flatMap(id => {
    const member = document.nodes[id]
    if (!member?.component) return []
    const values = Object.entries(member.component.variants ?? {})
      .filter(([, value]) => Boolean(value.trim()))
      .map(([axis, value]) => `${axis}: ${value}`)
    return [{ id, label: values.length ? values.join(' · ') : member.name }]
  })
  const ownVariants = !variants.length && node.component
    ? Object.entries(node.component.variants ?? {}).filter(([, value]) => Boolean(value.trim())).map(([axis, value]) => `${axis}: ${value}`)
    : []
  return <section aria-label={en ? 'Component' : '组件'} data-testid="dev-component-source">
    <h3>{en ? 'Component' : '组件'}</h3>
    <dl>
      {sourceNode && <div>
        <dt>{en ? 'Main component' : '母版'}</dt>
        <dd>{sourceNode.name}</dd>
      </div>}
      <div>
        <dt>{en ? 'Library' : '来源库'}</dt>
        <dd>{libraryName}</dd>
      </div>
    </dl>
    {sourceNode && <button type="button" data-testid="dev-go-to-main"
      disabled={navBusy}
      onClick={() => {
        if (editor.state?.busy || editor.interactionActive || !commitPendingEdits(editor)) return
        editor.goToMain(node.id)
      }}>
      {en ? 'Go to main component' : '跳转母版'}
    </button>}
    {(variants.length > 0 || ownVariants.length > 0) && <div data-testid="dev-variant-values">
      <h4>{en ? 'Variants' : '全部变体值'}</h4>
      <ul>
        {variants.length > 0
          ? variants.map(variant => <li key={variant.id}>
            <button type="button" onClick={() => void onCopy(variant.label, variant.label)}>{variant.label}</button>
          </li>)
          : ownVariants.map(value => <li key={value}>
            <button type="button" onClick={() => void onCopy(value, value)}>{value}</button>
          </li>)}
      </ul>
    </div>}
  </section>
}

export function DevSharedStyles({ document, node, en, onCopy }: {
  document: DesignDocument
  node: DesignNode
  en: boolean
  onCopy: CopyPlain
}) {
  const rows = Object.entries(node.styleRefs ?? {}).flatMap(([field, id]) => {
    const style = document.designSystem?.styles[id]
    if (!style) return []
    const category = field === 'textStyle' ? 'text' : 'layer'
    const linked = assetLink(document, category, id)
    const installed = document.designSystem?.sketchContainers?.sketchInstalledStyles as Record<string, string> | undefined
    const libraryId = linked?.library ?? installed?.[id]
    const library = libraryId ? document.designSystem?.libraries[libraryId]?.name ?? libraryId : undefined
    const path = library ? `${library}/${style.name}` : style.name
    const overridden = field === 'textStyle'
      ? isSketchTextStyleOverridden(document, node)
      : !!node.sketchLayerStyleOverridden
    const label = field === 'textStyle' ? (en ? 'Text Style' : '字符样式')
      : field === 'fills' ? (en ? 'Layer Style' : '图层样式')
        : field === 'strokes' ? (en ? 'Stroke Style' : '描边样式')
          : field === 'effects' ? (en ? 'Effect Style' : '效果样式')
            : field
    return [{ field, id, label, path, library, overridden }]
  })
  if (!rows.length) return null
  return <section aria-label={en ? 'Shared Styles' : '共享样式'} data-testid="dev-shared-styles">
    <h3>{en ? 'Shared Styles' : '共享样式'}</h3>
    <dl>
      {rows.map(row => <div key={`${row.field}:${row.id}`} data-testid="dev-shared-style"
        data-style-field={row.field} data-style-id={row.id} data-overridden={row.overridden || undefined}>
        <dt>
          <button type="button" title={en ? 'Copy style name and path' : '复制样式名称与路径'}
            aria-label={en ? `Copy ${row.label}` : `复制${row.label}`}
            onClick={() => void onCopy(row.path, row.label)}>
            {row.label}
          </button>
        </dt>
        <dd>
          <button type="button" onClick={() => void onCopy(row.path, row.label)}>
            {row.overridden ? <em>{row.path} *</em> : row.path}
          </button>
          {row.library && <small>{row.library}</small>}
        </dd>
      </div>)}
    </dl>
  </section>
}
