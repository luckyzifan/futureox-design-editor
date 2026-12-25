import type { Editor } from './engine'

/** Shared pending canvas-color-picker registry so the app shell can check
 * active eyedropper state without statically bundling the full picker module. */
export const pendingCanvasColorPickers = new WeakMap<Editor, unknown>()

export const hasCanvasColorPicker = (editor: Editor) => pendingCanvasColorPickers.has(editor)
