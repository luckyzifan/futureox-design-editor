import type { Editor } from './engine'

/** Sketch Insert/Shape presets that ride on an armed shape tool instead of
 * placing a default-size layer. One preset at a time; any other tool
 * activation clears it. */
export type SketchShapeToolPreset = 'triangle' | 'rounded-rectangle'

const presets = new WeakMap<Editor, SketchShapeToolPreset>()

export function sketchShapeToolPreset(editor: Editor): SketchShapeToolPreset | undefined {
  return presets.get(editor)
}

export function isSketchShapeToolPreset(editor: Editor, preset: SketchShapeToolPreset): boolean {
  return presets.get(editor) === preset
}

export function armSketchShapePreset(editor: Editor, preset: SketchShapeToolPreset): void {
  presets.set(editor, preset)
}

export function clearSketchShapePreset(editor: Editor): void {
  presets.delete(editor)
}
