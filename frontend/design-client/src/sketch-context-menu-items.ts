import type { Editor } from './engine'
import type { EditorCommand } from './editor-commands'
import type { InterfaceLocale } from './interface-preference'
import { defaultNodeName, node, paint, type DesignDocument, type DesignNode } from './model'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { allParents, apply, bounds, boxPoints, worldMatrix, type ParentMap } from './geometry'
import { isProtectedPage, pageDivider } from './fig-document'
import { isSketchHotspot } from './sketch-hotspot'
import { componentSourceId } from './component-navigation'
import { instanceHasChanges } from './components'
import type { CanvasMenuItem } from './canvas-menu-model'
import { shortcutLabel, type ShortcutContext } from './shortcut-profiles'

export const SKETCH_TEXT_SUBMENU_COMMANDS: readonly EditorCommand[] = [
  'text-align-left',
  'text-align-center',
  'text-align-right',
  'text-align-justify',
  'text-case-none',
  'text-case-upper',
  'text-case-lower',
  'text-list-none',
  'text-bullet-list',
  'text-numbered-list',
  'sketch-text-on-path',
  'detach-text-on-path',
]

export const SKETCH_MASK_MODE_COMMANDS: readonly EditorCommand[] = [
  'sketch-mask-outline',
  'sketch-mask-alpha',
]

type Bilingual = Readonly<Record<InterfaceLocale, string>>

const LABELS: Readonly<Record<string, Bilingual>> = {
  'sketch-mask-outline': { 'zh-CN': '轮廓蒙版', en: 'Outline Mask' },
  'sketch-mask-alpha': { 'zh-CN': 'Alpha 蒙版', en: 'Alpha Mask' },
  'go-to-main-component': { 'zh-CN': '转到组件源', en: 'Go to Component' },
  'reset-instance': { 'zh-CN': '重置覆写', en: 'Reset Overrides' },
  'sketch-toggle-template': { 'zh-CN': '设为模板', en: 'Set as Template' },
  'text-align-left': { 'zh-CN': '左对齐', en: 'Align Left' },
  'text-align-center': { 'zh-CN': '居中对齐', en: 'Align Center' },
  'text-align-right': { 'zh-CN': '右对齐', en: 'Align Right' },
  'text-align-justify': { 'zh-CN': '两端对齐', en: 'Justify' },
  'text-case-none': { 'zh-CN': '默认大小写', en: 'None' },
  'text-case-upper': { 'zh-CN': '全部大写', en: 'Uppercase' },
  'text-case-lower': { 'zh-CN': '全部小写', en: 'Lowercase' },
  'text-list-none': { 'zh-CN': '无列表', en: 'None' },
  'text-bullet-list': { 'zh-CN': '项目符号列表', en: 'Bulleted List' },
  'text-numbered-list': { 'zh-CN': '编号列表', en: 'Numbered List' },
  'sketch-text-on-path': { 'zh-CN': '路径文字', en: 'Text on Path' },
  'detach-text-on-path': { 'zh-CN': '脱离路径文字', en: 'Detach Text from Path' },
  'text-branch': { 'zh-CN': '文本', en: 'Text' },
  'new-frame': { 'zh-CN': '新建画框', en: 'New Frame' },
}

export function sketchContextLabel(key: string, locale: InterfaceLocale): string {
  return LABELS[key]?.[locale] ?? key
}

function insideComponentInstance(doc: DesignDocument, n: DesignNode, parents: ParentMap): boolean {
  for (let at: string | undefined = n.id; at && doc.nodes[at]; at = parents.get(at)) {
    const current = doc.nodes[at]
    if (current.instanceOrigin || current.instance) return true
  }
  return false
}

export function canToggleSketchMaskMode(nodes: readonly DesignNode[]): boolean {
  return nodes.length > 0 && nodes.every(n => !!n.mask && !n.instanceOrigin)
}

export function canToggleSketchTemplate(
  doc: DesignDocument,
  nodes: readonly DesignNode[],
  parents?: ParentMap,
): boolean {
  if (!nodes.length) return false
  const parentMap = parents ?? allParents(doc)
  const editablePages = new Set(
    doc.pages.filter(page => !isProtectedPage(doc, page.id) && !pageDivider(page)).map(page => page.id),
  )
  return nodes.every(layer => {
    const parentId = parentMap.get(layer.id)
    return (
      layer.kind === 'frame' &&
      !layer.component &&
      !layer.componentSet &&
      !layer.instance &&
      !layer.instanceOrigin &&
      !isSketchHotspot(doc, layer) &&
      Boolean(parentId && editablePages.has(parentId))
    )
  })
}

export function canAttachOrToggleSketchTextOnPath(
  doc: DesignDocument,
  nodes: readonly DesignNode[],
  parents: ParentMap,
): boolean {
  if (!nodes.length) return false
  const isEditable = (n: DesignNode) =>
    !isEffectivelyLocked(doc, n.id, parents) &&
    !isEffectivelyHidden(doc, n.id, parents) &&
    !insideComponentInstance(doc, n, parents)
  const isPathShape = (n: DesignNode) =>
    !['text', 'frame', 'section', 'group', 'slice'].includes(n.kind) &&
    !n.booleanOperation &&
    isEditable(n)
  if (nodes.length === 1) {
    const solo = nodes[0]
    return solo.kind === 'text' && !!solo.textPath && isEditable(solo)
  }
  const hasText = nodes.some(n => n.kind === 'text')
  const hasPath = nodes.some(isPathShape)
  if (!hasText || !hasPath) return false
  return nodes.every(n => (n.kind === 'text' ? isEditable(n) : isPathShape(n)))
}

/** Populate Sketch-mode official context menu additions (Mask mode, Component source
 * & reset overrides, Text submenu, and Frame Set as Template) into `available`. */
export function populateSketchStandardContextItems(options: {
  editor: Editor
  available: Map<EditorCommand, CanvasMenuItem>
  context: ShortcutContext
  locale: InterfaceLocale
  selectedNodes: readonly DesignNode[]
  parents: ParentMap
  disabled: boolean
  mutable: boolean
  structurallyMutable: boolean
}): void {
  const { editor, available, context, locale, selectedNodes, parents, disabled, mutable, structurallyMutable } = options
  const doc = editor.state.doc
  const sketchContext: ShortcutContext = { ...context, uiMode: 'sketch' }
  const setItem = (
    command: EditorCommand,
    group: string,
    allowed: boolean,
    extra: Partial<Pick<CanvasMenuItem, 'checked'>> = {},
  ) => {
    available.set(command, {
      command,
      group,
      label: sketchContextLabel(command, locale),
      shortcut: shortcutLabel(command, sketchContext),
      disabled: disabled || !allowed,
      ...extra,
    })
  }

  // 1. Mask layer selected -> Outline Mask & Alpha Mask
  if (canToggleSketchMaskMode(selectedNodes)) {
    const allAlpha = selectedNodes.every(n => n.maskType === 'alpha')
    const allOutline = selectedNodes.every(n => (n.maskType ?? 'shape') !== 'alpha')
    setItem('sketch-mask-outline', 'geometry', structurallyMutable, { checked: allOutline })
    setItem('sketch-mask-alpha', 'geometry', structurallyMutable, { checked: allAlpha })
  }

  // 2. Component instance selected -> Go to Component / Edit Source & Reset Overrides
  const selection = editor.state.selection
  if (selection.length === 1 && componentSourceId(doc, selection[0], parents)) {
    setItem('go-to-main-component', 'component', true)
  }
  const allInstances = selectedNodes.length > 0 && selectedNodes.every(n => !!n.instance && !n.instanceOrigin)
  if (allInstances) {
    const hasOverrides = selectedNodes.some(n => instanceHasChanges(doc, n.id))
    setItem('reset-instance', 'component', mutable && hasOverrides)
  }

  // 3. Frame / Artboard selected -> Set as Template
  if (canToggleSketchTemplate(doc, selectedNodes, parents)) {
    setItem('sketch-toggle-template', 'structure', mutable, {
      checked: selectedNodes.every(n => !!n.sketchTemplate),
    })
  }

  // 4. Text layer selected -> Text > submenu (alignment, case, lists, text on path)
  const hasText = selectedNodes.some(n => n.kind === 'text')
  if (hasText) {
    const editableText = mutable && selectedNodes.some(n => n.kind === 'text' && !n.instanceOrigin && !isEffectivelyLocked(doc, n.id, parents))
    const textNodes = selectedNodes.filter(n => n.kind === 'text')
    const singleAlign = textNodes.length > 0 && textNodes.every(n => (n.textStyle?.align ?? 'start') === (textNodes[0].textStyle?.align ?? 'start'))
      ? (textNodes[0].textStyle?.align ?? 'start')
      : undefined
    setItem('text-align-left', 'text', editableText, { checked: singleAlign === 'start' })
    setItem('text-align-center', 'text', editableText, { checked: singleAlign === 'center' })
    setItem('text-align-right', 'text', editableText, { checked: singleAlign === 'end' })
    setItem('text-align-justify', 'text', editableText, { checked: singleAlign === 'justify' })

    const singleCase = textNodes.length > 0 && textNodes.every(n => (n.textStyle?.textCase ?? 'original') === (textNodes[0].textStyle?.textCase ?? 'original'))
      ? (textNodes[0].textStyle?.textCase ?? 'original')
      : undefined
    setItem('text-case-none', 'text', editableText, { checked: singleCase === 'original' })
    setItem('text-case-upper', 'text', editableText, { checked: singleCase === 'upper' })
    setItem('text-case-lower', 'text', editableText, { checked: singleCase === 'lower' })

    setItem('text-list-none', 'text', editableText)
    setItem('text-bullet-list', 'text', editableText)
    setItem('text-numbered-list', 'text', editableText)

    const anyOnPath = textNodes.some(n => !!n.textPath)
    setItem(
      'sketch-text-on-path',
      'text',
      mutable && canAttachOrToggleSketchTextOnPath(doc, selectedNodes, parents),
      { checked: anyOnPath },
    )
    if (anyOnPath) {
      setItem('detach-text-on-path', 'text', editableText)
    }
  }
}

/** Insert a new Sketch-style Frame/Artboard onto the active page from the
 * layer tree empty-area context menu without overlapping existing top-level frames. */
export function createNewSketchFrameFromLayers(editor: Editor, locale: InterfaceLocale): string | null {
  if (editor.state.busy || editor.interactionActive || editor.readOnly) return null
  const width = 390
  const height = 844
  const gap = 80
  const doc = editor.state.doc
  const page = doc.pages.find(item => item.id === editor.state.page)
  if (!page || isProtectedPage(doc, page.id) || pageDivider(page)) return null
  let x = 0
  let y = 0
  let maxRight = -Infinity
  let firstTop: number | undefined
  const parents = allParents(doc)
  for (const childId of page.children) {
    const child = doc.nodes[childId]
    if (!child || parents.get(childId) !== page.id) continue
    const matrix = worldMatrix(doc, childId, parents)
    const worldBox = bounds(
      boxPoints({ x: 0, y: 0, width: child.width, height: child.height }).map(pt => apply(matrix, pt)),
    )
    if (!Number.isFinite(worldBox.x) || !Number.isFinite(worldBox.y) || !Number.isFinite(worldBox.width)) continue
    const right = worldBox.x + worldBox.width
    if (right > maxRight) maxRight = right
    if (firstTop === undefined) firstTop = worldBox.y
  }
  if (Number.isFinite(maxRight)) {
    x = Math.round(maxRight + gap)
    y = Math.round(firstTop ?? 0)
  }
  const created = node('frame', x, y, width, height)
  created.name = defaultNodeName('frame', locale)
  created.fills = [paint('#ffffff')]
  const result = editor.change(sketchContextLabel('new-frame', locale), draft => {
    const draftPage = draft.pages.find(item => item.id === editor.state.page)
    if (!draftPage) return
    draft.nodes[created.id] = created
    draftPage.children.push(created.id)
  }, [created.id])
  if (result.status !== 'committed') return null
  editor.requestReveal([created.id])
  return created.id
}
