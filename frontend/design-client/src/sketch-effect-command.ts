import type { Editor } from './engine'
import { createGlassEffect, prepareGlassFill } from './glass-effect-helpers'
import { interfacePreference } from './interface-preference'
import { effect } from './model'
import { canAddSketchEffect } from './blur-settings'

export type SketchAddEffectCommand =
  | 'sketch-add-glass'
  | 'sketch-add-layer-blur'
  | 'sketch-add-background-blur'
  | 'sketch-add-motion-zoom-blur'

export function addSketchEffectCommand(editor: Editor, ids: readonly string[], command: SketchAddEffectCommand) {
  const uiMode = interfacePreference.getSnapshot().uiMode
  const kind = command === 'sketch-add-glass' ? 'glass'
    : command === 'sketch-add-layer-blur' ? (uiMode === 'sketch' ? 'gaussian-blur' : 'blur')
    : command === 'sketch-add-background-blur' ? 'background-blur'
    : 'motion-blur'
  editor.updateProperties([...ids], (target, draft) => {
    if (target.effects.length >= 16) return
    if (uiMode === 'sketch' && !canAddSketchEffect(kind, target.effects, target)) return
    const added = kind === 'glass' ? createGlassEffect(uiMode) : effect(kind)
    if (uiMode === 'sketch' && kind === 'background-blur') added.sketchBackdrop = true
    if (kind === 'blur' || kind === 'gaussian-blur' || kind === 'background-blur' || kind === 'motion-blur') {
      added.radius = uiMode === 'figma' ? 4 : 10
    }
    if (kind === 'motion-blur') added.motionAngle = 0
    if (added.glass) {
      prepareGlassFill(target, uiMode)
      if (draft.schemaVersion < 5) draft.schemaVersion = 5
    }
    if ((kind === 'gaussian-blur' || kind === 'motion-blur') && draft.schemaVersion < 18) draft.schemaVersion = 18
    target.effects.push(added)
  }, '添加效果')
}
