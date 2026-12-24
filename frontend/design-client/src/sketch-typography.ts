import type { Editor } from './engine'
import { isFigmaTextCommand, setTextAlignment, type FigmaTextCommand } from './figma-text-shortcuts'
import { defaultTextStyle, type DesignDocument, type DesignNode, type TextRun, type TextStyle } from './model'
import { applyWholeTextStyle, styleTextRange } from './text'
import { sourceFonts, storeRemappedSourceFonts } from './font-matching'
import { OPENTYPE_GROUPS, openTypeFeatureState } from './typography-advanced'

export const sketchTypographyCommands = [
  'text-change-typeface', 'text-list-options', 'text-kern-default', 'text-kern-none',
  'text-ligature-default', 'text-ligature-none', 'text-ligature-all',
  'text-case-none', 'text-case-upper', 'text-case-lower',
  'text-align-top', 'text-align-middle', 'text-align-bottom', 'toggle-text-direction',
  'text-feature-liga', 'text-feature-dlig', 'text-feature-tnum',
  'text-baseline-default', 'text-baseline-superscript', 'text-baseline-subscript',
  'text-baseline-raise', 'text-baseline-lower',
] as const
export type SketchTypographyCommand = typeof sketchTypographyCommands[number] | `text-feature-${string}`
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
  return (sketchTypographyCommands as readonly string[]).includes(command) ||
    /^text-feature-[A-Za-z0-9_]{1,4}$/.test(command)
}
export function isTypographyCommand(command: string): command is TypographyCommand {
  return isSketchTypographyCommand(command) || isFigmaTextCommand(command) || isTextAlignment(command) ||
    ['text-bold', 'text-italic', 'text-underline', 'text-strikethrough'].includes(command)
}
const vertical = { 'text-align-top': 'top', 'text-align-middle': 'center', 'text-align-bottom': 'bottom' } as const
const cases = { 'text-case-none': 'original', 'text-case-upper': 'upper', 'text-case-lower': 'lower' } as const
const featureId = (value: string) => value.replace(/^[+-]/, '').slice(0, 4)
function editRange(doc: DesignDocument, node: DesignNode, from: number, to: number, patch: Partial<TextRun>) {
  storeRemappedSourceFonts(doc, node.id, styleTextRange(node, from, to, patch, sourceFonts(doc, node)))
}

function isWholeRange(node: DesignNode, range: TextRange) {
  return range === 'all' || range[0] === range[1] || (range[0] === 0 && range[1] === node.text.length)
}

function rangeFeatureEnabled(node: DesignNode, range: TextRange, tag: string, defaultOn: boolean): boolean {
  const base = node.textStyle?.features
  if (isWholeRange(node, range)) return openTypeFeatureState(base, tag, defaultOn)
  const [from, to] = range as readonly [number, number]
  let cursor = from
  for (const run of node.textRuns ?? []) {
    if (run.end <= cursor || run.start >= to) continue
    if (run.start > cursor && !openTypeFeatureState(base, tag, defaultOn)) return false
    const effective = run.features !== undefined ? run.features : base
    if (!openTypeFeatureState(effective, tag, defaultOn)) return false
    cursor = Math.min(to, run.end)
  }
  if (cursor < to && !openTypeFeatureState(base, tag, defaultOn)) return false
  return true
}

function setFeatures(doc: DesignDocument, node: DesignNode, range: TextRange, tags: readonly string[], value: readonly string[]) {
  const replace = (features: readonly string[] | undefined) => {
    const next = [...(features ?? []).filter(item => !tags.includes(featureId(item))), ...value]
    if (next.length > 16) throw Error('Too many font features')
    return next.length ? next : undefined
  }
  if (isWholeRange(node, range)) {
    const style = node.textStyle ??= defaultTextStyle()
    const features = replace(style.features)
    if (features) style.features = features
    else delete style.features
    for (const run of node.textRuns ?? []) if (run.features !== undefined) {
      // An explicit empty range list overrides the inherited run settings.
      run.features = replace(run.features) ?? []
    }
  } else {
    const [from, to] = range as readonly [number, number]
    const previous = [...(node.textRuns ?? [])]
    let start = from
    for (const run of previous) {
      if (run.end <= start || run.start >= to) continue
      const edge = Math.max(start, run.start)
      if (edge > start) editRange(doc, node, start, edge, { features: replace(node.textStyle?.features) ?? [] })
      start = Math.min(to, run.end)
      editRange(doc, node, edge, start, { features: replace(run.features ?? node.textStyle?.features) ?? [] })
    }
    if (start < to) editRange(doc, node, start, to, { features: replace(node.textStyle?.features) ?? [] })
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
  if (command === 'text-kern-default') {
    if (isWholeRange(node, range)) {
      applyWholeTextStyle(node, { letterSpacing: 0 })
      for (const run of node.textRuns ?? []) delete run.letterSpacing
    } else {
      const [from, to] = range as readonly [number, number]
      editRange(doc, node, from, to, { letterSpacing: 0 })
    }
    setFeatures(doc, node, range, ['kern'], [])
  } else if (command === 'text-kern-none') {
    setFeatures(doc, node, range, ['kern'], ['-kern'])
  } else if (command.startsWith('text-ligature-')) {
    const tags = ['liga', 'clig', 'dlig', 'hlig']
    setFeatures(doc, node, range, tags, command === 'text-ligature-all' ? tags :
      command === 'text-ligature-none' ? tags.map(tag => '-' + tag) : [])
  } else if (command.startsWith('text-feature-')) {
    const tag = command.slice('text-feature-'.length)
    const defaultOn = OPENTYPE_GROUPS.some(group => group.items.some(item => item.tag === tag && item.defaultOn))
    const enabled = rangeFeatureEnabled(node, range, tag, defaultOn)
    const nextValue = enabled ? (defaultOn ? ['-' + tag] : (isWholeRange(node, range) ? [] : ['-' + tag])) : [tag]
    setFeatures(doc, node, range, [tag], nextValue)
  } else if (command.startsWith('text-baseline-')) {
    // Sketch Baseline positions map onto the available OpenType vertical
    // position features; Use Default clears both.
    const tags = ['sups', 'subs']
    if (command === 'text-baseline-superscript' || command === 'text-baseline-raise') setFeatures(doc, node, range, tags, ['sups'])
    else if (command === 'text-baseline-subscript' || command === 'text-baseline-lower') setFeatures(doc, node, range, tags, ['subs'])
    else setFeatures(doc, node, range, tags, [])
  }
}

type InlineOwner = {
  field: HTMLTextAreaElement
  apply: (command: TypographyCommand) => boolean
  pasteRichText?: (parsed: import('./rich-text-paste').ParsedRichText) => boolean
}
const inlineOwners = new WeakMap<Editor, InlineOwner>()
export function bindInlineTypography(editor: Editor, owner: InlineOwner) {
  inlineOwners.set(editor, owner)
  return () => { if (inlineOwners.get(editor) === owner) inlineOwners.delete(editor) }
}
export function requestInlineTypography(editor: Editor, command: TypographyCommand, active: Element | null) {
  const owner = inlineOwners.get(editor)
  return owner?.field === active ? owner.apply(command) : undefined
}
export function requestInlineRichTextPaste(
  editor: Editor,
  active: Element | null,
  parsed: import('./rich-text-paste').ParsedRichText,
) {
  const owner = inlineOwners.get(editor)
  if (owner?.field !== active) return undefined
  return owner.pasteRichText ? owner.pasteRichText(parsed) : false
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
