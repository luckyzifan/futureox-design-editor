/** Sketch 2026.4.1 Layer > Corners ▸ (8 commands). */
import { MAX_SKETCH_RADIUS, rectangleCornerTarget } from './canvas-material-handles'
import { lockedSelectionIds } from './canvas-menu-model'
import type { Editor } from './engine'
import { isProtectedPage } from './fig-document'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignNode } from './model'
import { clearNodeBindings } from './node-binding-cleanup'
import { isNodeOnProtectedPage } from './protected-page-guard'

const CORNER_BINDING_PATHS = ['cornerRadius', 'radii.0', 'radii.1', 'radii.2', 'radii.3'] as const

export const sketchCornerSpecs = {
  'sketch-corners-auto': { zh: '自动', en: 'Auto' },
  'sketch-corners-max': { zh: '最大', en: 'Max' },
  'sketch-corners-rounded': { zh: '圆角', en: 'Rounded' },
  'sketch-corners-smooth': { zh: '平滑', en: 'Smooth' },
  'sketch-corners-angled': { zh: '斜角', en: 'Angled' },
  'sketch-corners-inside-square': { zh: '内方角', en: 'Inside Square' },
  'sketch-corners-inside-arc': { zh: '内弧角', en: 'Inside Arc' },
  'sketch-corners-reset': { zh: '恢复为默认值', en: 'Reset to Default' },
} as const

export type SketchCornerCommand = keyof typeof sketchCornerSpecs

export const sketchCornerCommandIds = Object.keys(sketchCornerSpecs) as SketchCornerCommand[]

export function isSketchCornerCommand(command: string): command is SketchCornerCommand {
  return Object.hasOwn(sketchCornerSpecs, command)
}

export function canEditSketchCorners(editor: Editor): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive || lockedSelectionIds(editor).length) return false
  const { doc, page } = editor.state
  if (isProtectedPage(doc, page)) return false
  const ids = editor.topSelection()
  if (!ids.length) return false
  const parents = editor.parentMap(doc)
  return ids.every(id => {
    const n = doc.nodes[id]
    return !!n && !n.instanceOrigin && !isEffectivelyLocked(doc, id, parents) &&
      !isNodeOnProtectedPage(doc, id, parents) && rectangleCornerTarget(n)
  })
}

export function applySketchCornerCommand(node: DesignNode, command: SketchCornerCommand): boolean {
  if (!rectangleCornerTarget(node)) return false
  switch (command) {
    case 'sketch-corners-auto':
      clearNodeBindings(node, CORNER_BINDING_PATHS)
      delete node.cornerStyles
      node.autoCorners = true
      return true
    case 'sketch-corners-max':
      clearNodeBindings(node, CORNER_BINDING_PATHS)
      delete node.autoCorners
      node.radii = [MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS]
      return true
    case 'sketch-corners-rounded':
      delete node.autoCorners
      delete node.cornerStyle
      delete node.cornerStyles
      node.smoothing = 0
      return true
    case 'sketch-corners-smooth':
      delete node.autoCorners
      delete node.cornerStyle
      delete node.cornerStyles
      node.smoothing = node.smoothing > 0 ? node.smoothing : 0.6
      return true
    case 'sketch-corners-angled':
      delete node.autoCorners
      delete node.cornerStyles
      node.cornerStyle = 'angled'
      node.smoothing = 0
      return true
    case 'sketch-corners-inside-square':
      delete node.autoCorners
      delete node.cornerStyles
      node.cornerStyle = 'inside-square'
      node.smoothing = 0
      return true
    case 'sketch-corners-inside-arc':
      delete node.autoCorners
      delete node.cornerStyles
      node.cornerStyle = 'inside-arc'
      node.smoothing = 0
      return true
    case 'sketch-corners-reset':
      clearNodeBindings(node, CORNER_BINDING_PATHS)
      delete node.autoCorners
      delete node.cornerStyle
      delete node.cornerStyles
      node.radii = [0, 0, 0, 0]
      node.smoothing = 0
      return true
  }
}

export function editSketchCorners(editor: Editor, command: SketchCornerCommand): boolean {
  if (!canEditSketchCorners(editor)) return false
  const ids = editor.topSelection()
  const needsSchema38 =
    command === 'sketch-corners-auto' ||
    command === 'sketch-corners-angled' ||
    command === 'sketch-corners-inside-square' ||
    command === 'sketch-corners-inside-arc'
  const label = `角：${sketchCornerSpecs[command].zh}`
  editor.updateProperties(ids, (target, doc) => {
    applySketchCornerCommand(target, command)
    if (needsSchema38 && doc.schemaVersion < 38) doc.schemaVersion = 38
  }, label)
  return true
}
