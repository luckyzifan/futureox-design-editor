import type { Editor } from './engine'
import { isFigmaTextCommand, setTextAlignment, type FigmaTextCommand } from './figma-text-shortcuts'
import { defaultTextStyle, type DesignDocument, type DesignNode, type TextRun, type TextStyle } from './model'
import { applyWholeTextStyle, styleTextRange } from './text'
import { sourceFonts, storeRemappedSourceFonts } from './font-matching'

export const sketchTypographyCommands = [
  'text-change-typeface', 'text-list-options', 'text-kern-default', 'text-kern-none',
  'text-ligature-default', 'text-ligature-none', 'text-ligature-all',
  'text-case-none', 'text-case-upper', 'text-case-lower',
  'text-align-top', 'text-align-middle', 'text-align-bottom', 'toggle-text-direction',
  'text-feature-liga', 'text-feature-dlig', 'text-feature-tnum',
] as const
export type SketchTypographyCommand = typeof sketchTypographyCommands[number]
const textAlignments = {
  'text-align-left': 'start', 'text-align-center': 'center', 'text-align-right': 'end', 'text-align-justify': 'justify',
} as const
export type TextAlignment = keyof typeof textAlignments
export type TypographyCommand = SketchTypographyCommand | FigmaTextCommand | TextAlignment |
  'text-bold' | 'text-italic' | 'text-underline' | 'text-strikethrough'
type TextRange = 'all' | readonly [number, number]

export function isTextAlignment(command: string): command is TextAlignment {
  return Object.hasOwn(textAlignments, command)
}
export function isSketchTypographyCommand(command: string): command is SketchTypographyCommand {
  return (sketchTypographyCommands as readonly string[]).includes(command)
}
export function isTypographyCommand(command: string): command is TypographyCommand {
  return isSketchTypographyCommand(command) || isFigmaTextCommand(command) || isTextAlignment(command) ||
    ['text-bold', 'text-italic', 'text-underline', 'text-strikethrough'].includes(command)
}
const vertical = { 'text-align-top': 'top', 'text-align-middle': 'center', 'text-align-bottom': 'bottom' } as const
const cases = { 'text-case-none': 'original', 'text-case-upper': 'upper', 'text-case-lower': 'lower' } as const
const featureId = (value: string) => value.replace(/^-/, '').slice(0, 4)
function editRange(doc: DesignDocument, node: DesignNode, from: number, to: number, patch: Partial<TextRun>) {
  storeRemappedSourceFonts(doc, node.id, styleTextRange(node, from, to, patch, sourceFonts(doc, node)))
}

function setFeatures(doc: DesignDocument, node: DesignNode, range: TextRange, tags: readonly string[], value: readonly string[]) {
  const replace = (features: readonly string[] | undefined) => {
    const next = [...(features ?? []).filter(item => !tags.includes(featureId(item))), ...value]
    if (next.length > 16) throw Error('Too many font features')
    return next.length ? next : undefined
  }
  if (range === 'all' || range[0] === 0 && range[1] === node.text.length) {
    const style = node.textStyle ??= defaultTextStyle()
    const features = replace(style.features)
    if (features) style.features = features
    else delete style.features
    for (const run of node.textRuns ?? []) if (run.features !== undefined) {
      // An explicit empty range list overrides the inherited run settings.
      run.features = replace(run.features) ?? []
    }
  } else if (range[0] < range[1]) {
    const previous = [...(node.textRuns ?? [])]
    let start = range[0]
    for (const run of previous) {
      if (run.end <= start || run.start >= range[1]) continue
      const edge = Math.max(start, run.start)
      if (edge > start) editRange(doc, node, start, edge, { features: replace(node.textStyle?.features) ?? [] })
      start = Math.min(range[1], run.end)
      editRange(doc, node, edge, start, { features: replace(run.features ?? node.textStyle?.features) ?? [] })
    }
    if (start < range[1]) editRange(doc, node, start, range[1], { features: replace(node.textStyle?.features) ?? [] })
  }
}

export function editSketchTypography(node: DesignNode, doc: DesignDocument,
  command: SketchTypographyCommand | TextAlignment, range: TextRange = 'all') {
  if (isTextAlignment(command)) {
    setTextAlignment(node, textAlignments[command], range)
    return
  }
  if (Object.hasOwn(cases, command)) {
    const textCase = cases[command as keyof typeof cases]
    if (textCase !== 'original' && doc.schemaVersion < 15) doc.schemaVersion = 15
    if (range === 'all' || range[0] === range[1]) applyWholeTextStyle(node, { textCase })
    else editRange(doc, node, range[0], range[1], { textCase })
    return
  }
  const patch: Partial<TextStyle> = Object.hasOwn(vertical, command)
    ? { verticalAlign: vertical[command as keyof typeof vertical] }
    : command === 'toggle-text-direction' ? { direction: node.textStyle?.direction === 'rtl' ? 'ltr' : 'rtl' } : {}
  if (Object.keys(patch).length) {
    applyWholeTextStyle(node, patch)
    return
  }
  if (command === 'text-kern-default' || command === 'text-kern-none') {
    if (range === 'all' || range[0] === range[1]) {
      applyWholeTextStyle(node, { letterSpacing: 0 })
      for (const run of node.textRuns ?? []) delete run.letterSpacing
    } else editRange(doc, node, range[0], range[1], { letterSpacing: 0 })
    setFeatures(doc, node, range, ['kern'], command === 'text-kern-none' ? ['-kern'] : [])
  } else if (command.startsWith('text-ligature-')) {
    const tags = ['liga', 'clig', 'dlig', 'hlig']
    setFeatures(doc, node, range, tags, command === 'text-ligature-all' ? tags :
      command === 'text-ligature-none' ? tags.map(tag => '-' + tag) : [])
  } else if (command.startsWith('text-feature-')) {
    const tag = command.slice(-4)
    const enabled = node.textStyle?.features?.some(feature => featureId(feature) === tag && !feature.startsWith('-') && !feature.endsWith('=0'))
    setFeatures(doc, node, range, [tag], [enabled ? '-' + tag : tag])
  }
}

type InlineOwner = { field: HTMLTextAreaElement; apply: (command: TypographyCommand) => boolean }
const inlineOwners = new WeakMap<Editor, InlineOwner>()
export function bindInlineTypography(editor: Editor, owner: InlineOwner) {
  inlineOwners.set(editor, owner)
  return () => { if (inlineOwners.get(editor) === owner) inlineOwners.delete(editor) }
}
export function requestInlineTypography(editor: Editor, command: TypographyCommand, active: Element | null) {
  const owner = inlineOwners.get(editor)
  return owner?.field === active ? owner.apply(command) : undefined
}

type InspectorCommand = 'text-change-typeface' | 'text-list-options'
const inspectorOpeners = new WeakMap<Editor, (command: InspectorCommand) => boolean>()
export function bindTypographyInspector(editor: Editor, open: (command: InspectorCommand) => boolean) {
  inspectorOpeners.set(editor, open)
  return () => { if (inspectorOpeners.get(editor) === open) inspectorOpeners.delete(editor) }
}
export function requestTypographyInspector(editor: Editor, command: InspectorCommand) {
  return inspectorOpeners.get(editor)?.(command) ?? false
}
