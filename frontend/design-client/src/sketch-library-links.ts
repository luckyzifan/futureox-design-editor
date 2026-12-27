import type { Editor } from './engine'
import { uid, type DesignDocument } from './model'
import type { SketchComponentCategory as Category } from './SketchComponentsView'
import { interfacePreference } from './interface-preference'
import { readSketchNodeBinding, deleteSketchNodeBinding } from './sketch-node-bindings'
import { variantOwner } from './sketch-variants'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { placeAsset, assetTree } from './sketch-asset-actions'
import { cloneValue } from './draft'
import { applySketchLayerStyle, bumpStyleEffectsSchema, captureLayerStyle } from './sketch-layer-style'
import { captureSharedCorners } from './sketch-shared-corners'
import { captureSharedContext, cloneSharedStyleContext, writeSharedStyleContext } from './sketch-shared-context'
import { cloneSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'
import { captureTextStyle, isSketchTextStyleOverridden, type Typography } from './sketch-shared-style'
import { inheritSketchTypography } from './sketch-library-resources'
import { createSketchSwatch } from './sketch-swatch'
import { variableValue, type LibraryPackage } from './design-system'
import { validColor } from './color'
import { registerSketchLibrary, sketchLibrarySourceFile } from './sketch-library-registry'
import { findComponentPage } from './component-pages'
import { commitPendingEdits } from './pending-edits'

export type LinkedAsset = { library: string; category: Category; id: string; remote?: string }
type ForeignStyle = { libraryID: string; remoteStyleID?: string; localSharedStyle?: { do_objectID: string } }
type ForeignSwatch = { libraryID: string; remoteSwatchID?: string; localSwatch?: { do_objectID: string } }

const SKETCH_UNLINK_MESSAGES = {
  en: {
    unlinkAction: 'Unlink from Library',
    missingLibrary: 'Library not found.',
    selectComponent: 'Select a component instance.',
    repairVariantSet: 'Repair the variant set first.',
    incompleteSource: 'The library source is incomplete.',
    selectTemplate: 'Select a template.',
    cannotConvertColor: 'This color variable cannot be converted.',
    unsupportedResource: 'This resource is not supported.',
    componentsPage: 'Components',
    movedToComponents: (name: string) => `"${name}" was moved to the Components page`,
  },
  'zh-CN': {
    unlinkAction: '与组件库取消关联',
    missingLibrary: '组件库不存在',
    selectComponent: '请选择组件实例',
    repairVariantSet: '请先修复变体集',
    incompleteSource: '组件库来源不完整',
    selectTemplate: '请选择模板',
    cannotConvertColor: '无法转换此颜色变量',
    unsupportedResource: '不支持此资源',
    componentsPage: '组件',
    movedToComponents: (name: string) => `“${name}”已移至组件页面`,
  },
} as const

type UnlinkMessages = (typeof SKETCH_UNLINK_MESSAGES)[keyof typeof SKETCH_UNLINK_MESSAGES]

function findLibraryRecord(system: DesignDocument['designSystem'], lib: string) {
  if (!system || !lib) return undefined
  if (Object.hasOwn(system.libraries, lib)) return { id: lib, record: system.libraries[lib] }
  const needle = lib.toLowerCase()
  for (const [id, record] of Object.entries(system.libraries)) {
    if (id.toLowerCase() === needle) return { id, record }
  }
  return undefined
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function remapPrototypeExpressionVariable(expr: unknown, oldId: string, nextId: string): void {
  if (!isRecord(expr)) return
  if (expr.kind === 'variable' && expr.id === oldId) {
    expr.id = nextId
    return
  }
  if (isRecord(expr.arg)) remapPrototypeExpressionVariable(expr.arg, oldId, nextId)
  if (isRecord(expr.left)) remapPrototypeExpressionVariable(expr.left, oldId, nextId)
  if (isRecord(expr.right)) remapPrototypeExpressionVariable(expr.right, oldId, nextId)
  if (isRecord(expr.cond)) remapPrototypeExpressionVariable(expr.cond, oldId, nextId)
  if (isRecord(expr.thenExpr)) remapPrototypeExpressionVariable(expr.thenExpr, oldId, nextId)
  if (isRecord(expr.elseExpr)) remapPrototypeExpressionVariable(expr.elseExpr, oldId, nextId)
  if (Array.isArray(expr.args)) {
    for (const arg of expr.args) remapPrototypeExpressionVariable(arg, oldId, nextId)
  }
}

function remapPrototypeActionVariable(action: unknown, oldId: string, nextId: string): void {
  if (!isRecord(action)) return
  if (action.kind === 'set-variable' && action.targetVariableSetId === undefined && action.target === oldId) {
    action.target = nextId
  }
  for (const field of ['targetVariable', 'transitionDurationVar', 'transitionEasingVar'] as const) {
    if (action[field] === oldId) action[field] = nextId
  }
  if (isRecord(action.targetVariableData) && action.targetVariableData.id === oldId) {
    action.targetVariableData.id = nextId
  }
  if (action.expression !== undefined) remapPrototypeExpressionVariable(action.expression, oldId, nextId)
  if (action.linkParam !== undefined) remapPrototypeExpressionVariable(action.linkParam, oldId, nextId)
  if (Array.isArray(action.thenActions)) {
    for (const child of action.thenActions) remapPrototypeActionVariable(child, oldId, nextId)
  }
  if (Array.isArray(action.elseIf)) {
    for (const branch of action.elseIf) {
      if (!isRecord(branch)) continue
      if (branch.condition !== undefined) remapPrototypeExpressionVariable(branch.condition, oldId, nextId)
      if (Array.isArray(branch.actions)) {
        for (const child of branch.actions) remapPrototypeActionVariable(child, oldId, nextId)
      }
    }
  }
  if (Array.isArray(action.elseActions)) {
    for (const child of action.elseActions) remapPrototypeActionVariable(child, oldId, nextId)
  }
}

function remapPrototypeVariableReferences(
  draft: DesignDocument,
  installed: ReadonlySet<string>,
  oldId: string,
  nextId: string,
): void {
  const interactions = draft.prototype?.interactions
  if (!interactions) return
  for (const [nodeId, events] of Object.entries(interactions)) {
    if (installed.has(nodeId) || !Array.isArray(events)) continue
    for (const event of events) {
      if (!isRecord(event)) continue
      if (isRecord(event.condition) && event.condition.variable === oldId) {
        event.condition.variable = nextId
      }
      if (Array.isArray(event.actions)) {
        for (const action of event.actions) remapPrototypeActionVariable(action, oldId, nextId)
      }
      if (Array.isArray(event.endActions)) {
        for (const action of event.endActions) remapPrototypeActionVariable(action, oldId, nextId)
      }
    }
  }
}

// The actual source file is supplied by the user, never by file paths embedded
// in Sketch or FD metadata. The application-level registry keys it by the
// library identity and release digest so closing/reopening a document does not
// sever the link. The digest ties it to a particular installed release.
export type LibrarySource = { file?: File; workingId?: string; packageJson?: string }
export function registerLibrarySource(
  editor: Editor,
  lib: string,
  file: File | undefined,
  workingId?: string,
  pkg?: LibraryPackage,
) {
  const doc = editor.authoredDocument
  const found = findLibraryRecord(doc.designSystem, lib)
  if (!found) return
  registerSketchLibrary({
    id: found.id,
    name: found.record.name,
    version: found.record.version,
    digest: found.record.digest,
    file,
    workingId,
    package: pkg,
  })
}
export const librarySource = (editor: Editor, lib: string): LibrarySource | undefined => {
  const found = findLibraryRecord(editor.authoredDocument.designSystem, lib)
  if (!found) return
  return sketchLibrarySourceFile(found.id, found.record.digest)
}

export function assetLink(doc: DesignDocument, category: Category, id: string): LinkedAsset | undefined {
  const system = doc.designSystem
  if (!system) return
  const ref = (library: string, remote?: string) => ({ library, category, id, remote })
  if (category === 'layer' || category === 'text' || category === 'color') {
    const i = id.indexOf('/')
    if (i > 0) return ref(id.slice(0, i), id.slice(i + 1))
    if (category === 'color') {
      const swatches = system.sketchContainers?.foreignSwatches as ForeignSwatch[] | undefined
      const wireMap = system.sketchContainers?.sketchSwatchVariables as Record<string, string> | undefined
      const targetUpper = (wireMap?.[id] ?? id).toUpperCase()
      const source = Array.isArray(swatches)
        ? swatches.find(row => {
            const localId = row.localSwatch?.do_objectID?.toUpperCase()
            return localId === id.toUpperCase() || localId === targetUpper
          })
        : undefined
      if (source?.libraryID) return ref(source.libraryID.toLowerCase(), source.remoteSwatchID)
      return
    }
    const styles = system.sketchContainers?.[category === 'text' ? 'foreignTextStyles' : 'foreignLayerStyles'] as
      ForeignStyle[] | undefined
    const source = Array.isArray(styles) ? styles.find(row => row.localSharedStyle?.do_objectID === id) : undefined
    if (source?.libraryID) return ref(source.libraryID.toLowerCase(), source.remoteStyleID)
    return
  }
  for (const [library, record] of Object.entries(system.libraries)) {
    const entry = Object.entries(record.nodeMap ?? {}).find(([, local]) => local === id)
    if (entry) return ref(library, entry[0])
  }
  const node = doc.nodes[id]
  if (node) {
    const library = readSketchNodeBinding(doc, node, 'sketchForeignLibraryID')
    if (library) return ref(library.toLowerCase())
  } else {
    const metadata = system.sketchContainers?.nodeMetadata as
      | Record<string, { bindings?: Record<string, unknown> }>
      | undefined
    const stored = metadata?.[id]?.bindings?.sketchForeignLibraryID
    if (typeof stored === 'string' && stored) return ref(stored.toLowerCase())
    const unresolved = system.sketchContainers?.foreignSymbolsUnresolved
    if (Array.isArray(unresolved)) {
      for (const row of unresolved as Array<Record<string, unknown>>) {
        if (!row || typeof row !== 'object') continue
        const symbolId = row.symbolID ?? row.do_objectID ??
          (row.originalMaster as { symbolID?: unknown } | undefined)?.symbolID
        if (symbolId === id && typeof row.libraryID === 'string' && row.libraryID)
          return ref(row.libraryID.toLowerCase())
      }
    }
  }
}

export type LibraryActions = {
  edit: (link: LinkedAsset, options?: { fromHome?: boolean }) => void
  visit: (source: string, instance: string) => void
}
const actions = new WeakMap<Editor, LibraryActions>()
export type SketchUnlinkMoveNotice = {
  documentId: string
  pageId: string
  nodeId: string
  name: string
  category: 'symbols' | 'frames' | 'graphics'
  seq: number
}
let unlinkMoveSeq = 1
const unlinkMoveListeners = new Set<(notice: SketchUnlinkMoveNotice) => void>()

export function subscribeSketchUnlinkMove(listener: (notice: SketchUnlinkMoveNotice) => void) {
  unlinkMoveListeners.add(listener)
  return () => { unlinkMoveListeners.delete(listener) }
}

function publishSketchUnlinkMove(notice: SketchUnlinkMoveNotice) {
  for (const listener of [...unlinkMoveListeners]) listener(notice)
}

function sketchNodePageId(doc: DesignDocument, nodeId: string): string | undefined {
  for (const page of doc.pages) {
    const stack = [...page.children]
    const seen = new Set<string>()
    while (stack.length) {
      const id = stack.pop()
      if (!id || seen.has(id)) continue
      seen.add(id)
      if (id === nodeId) return page.id
      const node = doc.nodes[id]
      if (node) stack.push(...node.children)
    }
  }
}

export function bindLibraryActions(editor: Editor, next: LibraryActions) {
  actions.set(editor, next)
  return () => {
    if (actions.get(editor) === next) actions.delete(editor)
  }
}

export function editLibrary(editor: Editor, link: LinkedAsset, options?: { fromHome?: boolean }) {
  actions.get(editor)?.edit(link, options)
}

export function visitSketchSource(editor: Editor, source: string, instance: string) {
  if (interfacePreference.getSnapshot().uiMode !== 'sketch') return false
  const linked = assetLink(editor.authoredDocument, 'symbols', source)
  if (linked) {
    if (librarySource(editor, linked.library)) editLibrary(editor, linked)
    else
      editor.notify(
        interfacePreference.getSnapshot().locale === 'en'
          ? 'The source library cannot be edited.'
          : '无法编辑来源组件库。',
      )
    return true
  }
  const handler = actions.get(editor)
  handler?.visit(source, instance)
  return !!handler
}

/** Keep the exact local IDs, component keys and nested override paths. Moving
 * the whole family also keeps every instance of every variant linked. */
function unlinkSymbol(draft: DesignDocument, link: LinkedAsset, msg: UnlinkMessages) {
  const system = draft.designSystem
  if (!system) throw Error(msg.missingLibrary)
  const node = draft.nodes[link.id]
  if (!node?.component) throw Error(msg.selectComponent)
  const family = variantOwner(draft, node.id)
  if (family && !family.componentSet) throw Error(msg.repairVariantSet)
  const root = family ?? node
  const parent = allParents(draft).get(root.id)
  const current = draft.pages.find(p => p.id === parent)
  if (!current) throw Error(msg.incompleteSource)
  const members = assetTree(draft, root.id)
  const lib = findLibraryRecord(system, link.library)?.record
  const reserved = new Set<string>()
  for (const library of Object.values(system.libraries)) if (library.pageId) reserved.add(library.pageId)
  reserved.add(current.id)
  let destination = findComponentPage(draft, reserved)
  if (!destination) {
    destination = { id: uid(), name: msg.componentsPage, background: '#ffffff', children: [] }
    draft.pages.push(destination)
  }
  if (lib) {
    lib.componentIds = (lib.componentIds ?? []).filter(id => !members[id])
    for (const [remote, local] of Object.entries(lib.nodeMap ?? {})) if (members[local]) delete lib.nodeMap[remote]
  }
  for (const n of Object.values(members)) {
    for (const field of [
      'sketchForeignLibraryID',
      'sketchForeignSymbolRaw',
      'sketchForeignVariantSetRaw',
      'sketchInstalledWireID',
      'sketchLibrarySource',
    ])
      deleteSketchNodeBinding(draft, n, field)
  }
  current.children = current.children.filter(id => id !== root.id)
  placeAsset(draft, destination.children, root, false)
  destination.children.push(root.id)
  return node.id
}


/** Unlink a library template family into an ordinary local template page. */
function unlinkTemplate(draft: DesignDocument, link: LinkedAsset, msg: UnlinkMessages) {
  const system = draft.designSystem
  if (!system) throw Error(msg.missingLibrary)
  const root = draft.nodes[link.id]
  if (!root?.sketchTemplate) throw Error(msg.selectTemplate)
  const members = assetTree(draft, root.id)
  const parent = allParents(draft).get(root.id)
  const current = draft.pages.find(p => p.id === parent)
  if (!current) throw Error(msg.incompleteSource)
  const lib = findLibraryRecord(system, link.library)?.record
  if (lib) {
    lib.componentIds = (lib.componentIds ?? []).filter(id => !members[id])
    for (const [remote, local] of Object.entries(lib.nodeMap ?? {})) if (members[local]) delete lib.nodeMap[remote]
  }
  for (const n of Object.values(members)) {
    for (const field of [
      'sketchForeignLibraryID',
      'sketchForeignSymbolRaw',
      'sketchForeignVariantSetRaw',
      'sketchInstalledWireID',
      'sketchLibrarySource',
    ])
      deleteSketchNodeBinding(draft, n, field)
  }
  const reserved = new Set<string>()
  for (const library of Object.values(system.libraries)) if (library.pageId) reserved.add(library.pageId)
  reserved.add(current.id)
  let destination = findComponentPage(draft, reserved)
  if (!destination) {
    destination = { id: uid(), name: msg.componentsPage, background: '#ffffff', children: [] }
    draft.pages.push(destination)
  }
  current.children = current.children.filter(id => id !== root.id)
  placeAsset(draft, destination.children, root, false)
  destination.children.push(root.id)
  return root.id
}

export function unlinkAsset(editor: Editor, base: DesignDocument, link: LinkedAsset, updateFrom?: string) {
  if (
    editor.readOnly ||
    editor.authoredDocument !== base ||
    interfacePreference.getSnapshot().uiMode !== 'sketch' ||
    editor.interactionActive ||
    editor.state.busy
  )
    return
  if (!commitPendingEdits(editor)) return
  const currentBase = editor.authoredDocument
  const currentLink = assetLink(currentBase, link.category, link.id)
  if (
    editor.readOnly ||
    currentBase.id !== base.id ||
    interfacePreference.getSnapshot().uiMode !== 'sketch' ||
    editor.interactionActive ||
    editor.state.busy ||
    !currentLink ||
    currentLink.library.toLowerCase() !== link.library.toLowerCase()
  )
    return
  const msg = SKETCH_UNLINK_MESSAGES[interfacePreference.getSnapshot().locale]
  const baseParents = allParents(currentBase)
  const original = updateFrom ? currentBase.nodes[updateFrom] : undefined
  if (updateFrom) {
    if (
      !original ||
      isEffectivelyLocked(currentBase, original.id, baseParents) ||
      original.instance ||
      original.instanceOrigin
    )
      return
    if (link.category === 'layer') {
      if (
        !original.sketchLayerStyleOverridden ||
        original.styleRefs?.fills !== link.id ||
        original.styleRefs.strokes ||
        original.styleRefs.effects
      )
        return
    } else if (link.category === 'text') {
      if (
        original.kind !== 'text' ||
        original.styleRefs?.textStyle !== link.id ||
        !isSketchTextStyleOverridden(currentBase, original)
      )
        return
    } else {
      return
    }
  }
  let resultId = ''
  const originalPageId = baseParents.get(link.id)
  const result = editor.change(msg.unlinkAction, draft => {
    if (link.category === 'symbols') {
      resultId = unlinkSymbol(draft, link, msg)
      return
    }
    if (link.category === 'frames' || link.category === 'graphics') {
      resultId = unlinkTemplate(draft, link, msg)
      return
    }
    const s = draft.designSystem
    if (!s) throw Error(msg.missingLibrary)
    const fields = (s.sketchContainers ??= {})
    const key = link.id
    let previousTextStyle: Typography | undefined
    if (link.category === 'color') {
      const v = s.variables[key]
      const collection = v ? s.collections[v.collection] : undefined
      const values: Record<string, string> = {}
      if (v?.kind === 'color' && collection) {
        for (const mode of collection.modes) {
          let candidate = typeof v.values[mode] === 'string' ? v.values[mode] : undefined
          if (typeof candidate !== 'string' || !validColor(candidate, !!draft.colorManagement)) {
            let resolved: unknown
            try {
              resolved = variableValue(s, key, { ...s.activeModes, [v.collection]: mode })
            } catch {
              resolved = undefined
            }
            candidate = typeof resolved === 'string' && validColor(resolved, !!draft.colorManagement)
              ? resolved
              : undefined
          }
          if (candidate) values[mode] = candidate
        }
      }
      const defaultMode = collection?.defaultMode ?? collection?.modes[0] ?? ''
      const orderedModes = collection?.modes ?? []
      let color = values[defaultMode] ?? values[orderedModes[0]]
      if (!color) {
        let resolved: unknown
        try {
          resolved = variableValue(s, key)
        } catch {
          resolved = undefined
        }
        if (typeof resolved === 'string') color = resolved
      }
      if (
        v?.kind !== 'color' ||
        !collection ||
        !orderedModes.length ||
        typeof color !== 'string' ||
        !validColor(color, !!draft.colorManagement)
      )
        throw Error(msg.cannotConvertColor)
      const preserveModes = orderedModes.length > 1
      resultId = createSketchSwatch(
        draft,
        v.name,
        color,
        preserveModes
          ? {
              modes: orderedModes,
              defaultMode: collection.defaultMode,
              values,
              description: v.description,
            }
          : { description: v.description },
      )
    } else if (link.category === 'layer') {
      resultId = uid().toUpperCase()
      const prior = s.styles[key]
      if (original) {
        const updated = captureLayerStyle(original, prior.name)
        if (!prior.sketchCorners) delete updated.sketchCorners
        else updated.sketchCorners = cloneValue(prior.sketchCorners.enabled
          ? captureSharedCorners(original, prior.sketchCorners) ?? prior.sketchCorners
          : prior.sketchCorners)
        s.styles[resultId] = updated
        writeSharedStyleFade(draft, resultId, original.sketchFade ? cloneValue(original.sketchFade) : undefined)
        writeSharedStyleContext(draft, resultId, captureSharedContext(original))
        delete draft.nodes[original.id].sketchLayerStyleOverridden
        if (draft.schemaVersion < 12) draft.schemaVersion = 12
        bumpStyleEffectsSchema(draft, updated.effects, original.sketchFade)
      } else {
        s.styles[resultId] = cloneValue(prior)
        cloneSharedStyleFade(draft, key, resultId)
        cloneSharedStyleContext(draft, key, resultId)
      }
      const fidelity = fields.sharedStyleFidelity as Record<string, unknown> | undefined
      if (fidelity?.[key]) fidelity[resultId] = cloneValue(fidelity[key])
    } else if (link.category === 'text') {
      resultId = uid().toUpperCase()
      const prior = s.styles[key]
      previousTextStyle = cloneValue(prior.value) as Typography
      if (original) {
        s.styles[resultId] = captureTextStyle(original, prior.name, previousTextStyle)
        delete draft.nodes[original.id].sketchTextStyleOverridden
        if (draft.schemaVersion < 4) draft.schemaVersion = 4
      } else {
        s.styles[resultId] = cloneValue(prior)
      }
      const fidelity = fields.sharedStyleFidelity as Record<string, unknown> | undefined
      if (fidelity?.[key]) fidelity[resultId] = cloneValue(fidelity[key])
    } else throw Error(msg.unsupportedResource)
    // Installed definitions remain available to other components belonging
    // to the library. Relink consumers only, including authored overrides.
    const installed = new Set(Object.values(s.libraries).flatMap(l => Object.values(l.nodeMap ?? {})))
    const draftParents = allParents(draft)
    for (const n of Object.values(draft.nodes)) {
      if (installed.has(n.id) || n.instanceOrigin || isEffectivelyLocked(draft, n.id, draftParents)) continue
      const field = link.category === 'color' ? 'bindings' : 'styleRefs'
      for (const target of [n, ...Object.values(n.instance?.overrides ?? {})]) {
        const refs = target[field] as Record<string, string> | undefined
        if (!refs) continue
        for (const path of Object.keys(refs)) {
          if (refs[path] !== key) continue
          refs[path] = resultId
          if (target === n && field === 'styleRefs' && resultId) {
            const style = s.styles[resultId]
            if (path === 'fills' && style?.kind === 'paint' && !n.sketchLayerStyleOverridden)
              applySketchLayerStyle(n, resultId, style, draft)
            else if (
              path === 'textStyle' &&
              style?.kind === 'text' &&
              original &&
              n.kind === 'text' &&
              n.id !== original.id &&
              !n.sketchTextStyleOverridden &&
              previousTextStyle
            )
              inheritSketchTypography(n, previousTextStyle, style.value as Typography)
          }
        }
      }
    }
    if (link.category === 'color' && resultId) {
      const sourceLibraryLower = link.library.toLowerCase()
      for (const [styleId, style] of Object.entries(s.styles)) {
        if (!style.bindings) continue
        const styleCategory = style.kind === 'text' ? 'text' : 'layer'
        if (assetLink(draft, styleCategory, styleId)?.library.toLowerCase() === sourceLibraryLower) continue
        for (const path of Object.keys(style.bindings)) {
          if (style.bindings[path] === key) style.bindings[path] = resultId
        }
      }
      for (const [varId, variable] of Object.entries(s.variables)) {
        if (varId === key || varId === resultId) continue
        if (assetLink(draft, 'color', varId)?.library.toLowerCase() === sourceLibraryLower) continue
        for (const [mode, val] of Object.entries(variable.values)) {
          if (val && typeof val === 'object' && 'alias' in val && val.alias === key) {
            variable.values[mode] = { alias: resultId }
          }
        }
      }
      for (const collection of Object.values(s.collections)) {
        if (!collection.overrides) continue
        for (const modeMap of Object.values(collection.overrides)) {
          for (const [mode, val] of Object.entries(modeMap)) {
            if (val && typeof val === 'object' && 'alias' in val && val.alias === key) {
              modeMap[mode] = { alias: resultId }
            }
          }
        }
      }
      remapPrototypeVariableReferences(draft, installed, key, resultId)
    }
  })
  if (result.status !== 'committed') return
  if (resultId && (link.category === 'symbols' || link.category === 'frames' || link.category === 'graphics')) {
    const current = editor.authoredDocument
    const pageId = sketchNodePageId(current, resultId)
    if (pageId && originalPageId && pageId !== originalPageId) {
      const name = current.nodes[resultId]?.name || link.id
      publishSketchUnlinkMove({ documentId: current.id, pageId, nodeId: resultId, name, category: link.category, seq: unlinkMoveSeq++ })
      editor.notify(
        msg.movedToComponents(name),
        { key: 'layersMovedToPage', pageName: msg.componentsPage, layerName: name, count: 1 },
      )
    }
  }
  return resultId
}
