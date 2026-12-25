import type { Editor } from './engine'
import { runChromeCommand } from './chrome-commands'
import { around, rotate } from './geometry'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { lockedSelectionIds } from './canvas-menu-model'
import { selectionPivotWorld, selectionRotationCenterWorld } from './selection-pivot'
import { requestLayerFindStep } from './layer-find-session'
import { requestOpenPanel } from './command-search-copy'
import { applySelectionTextIndentation } from './figma-text-shortcuts'
import {
  FIGMA_PREFERENCE_TOGGLE_COMMANDS,
  dispatchFigmaPreferenceCommand,
  isFigmaPreferenceToggleCommand,
} from './figma-preferences'

export const FIGMA_EXTENDED_COMMANDS = [
  ...FIGMA_PREFERENCE_TOGGLE_COMMANDS,
  'toggle-outline-hidden-layers',
  'toggle-outline-object-bounds',
  'show-layers-panel',
  'show-assets-panel',
  'show-design-panel',
  'show-prototype-panel',
  'toggle-variables-panel',
  'toggle-memory-usage',
  'find-next',
  'find-previous',
  'copy-as-css-all',
  'copy-as-animated-svg',
  'increase-text-indentation',
  'decrease-text-indentation',
  'rotate-layer-cw',
  'rotate-layer-ccw',
  'rotate-layer-cw-large',
  'rotate-layer-ccw-large',
] as const

export type FigmaExtendedCommand = typeof FIGMA_EXTENDED_COMMANDS[number]

export function isFigmaExtendedCommand(command: string): command is FigmaExtendedCommand {
  return (FIGMA_EXTENDED_COMMANDS as readonly string[]).includes(command)
}

const OUTLINE_OPTION_COPY: Record<InterfaceLocale, {
  hiddenOn: string
  hiddenOff: string
  boundsOn: string
  boundsOff: string
}> = {
  en: {
    hiddenOn: 'Outlines include hidden layers',
    hiddenOff: 'Outlines exclude hidden layers',
    boundsOn: 'Outlines include object bounds',
    boundsOff: 'Outlines exclude object bounds',
  },
  'zh-CN': {
    hiddenOn: '轮廓视图已包含隐藏图层',
    hiddenOff: '轮廓视图已排除隐藏图层',
    boundsOn: '轮廓视图已包含对象边界',
    boundsOff: '轮廓视图已排除对象边界',
  },
}

function applyStepRotation(editor: Editor, degrees: number): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  if (editor.state.selection.some(id => editor.state.doc.nodes[id]?.kind === 'section')) return false
  if (lockedSelectionIds(editor).length) return false
  const top = editor.topSelection(false)
  if (!top.length || editor.selectionSplitsLocked()) return false
  const pivot = selectionPivotWorld(editor)
  const box = editor.selectionBounds()
  const center = pivot ?? selectionRotationCenterWorld(editor) ?? (box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : undefined)
  if (!center) return false
  const label = degrees > 0 ? `顺时针旋转 ${Math.abs(degrees)}°` : `逆时针旋转 ${Math.abs(degrees)}°`
  editor.transformSelection(around(center, rotate(degrees)), label)
  return true
}

/** Handles pure-local Figma preference toggles, outline sub-options, Find stepping,
 * indentation, step rotation, Variables toggle, and local Memory Usage panel.
 * Returns true if the command was handled (caller does not continue). */
export function dispatchFigmaExtendedCommand(editor: Editor, command: string): boolean {
  if (isFigmaPreferenceToggleCommand(command)) {
    return dispatchFigmaPreferenceCommand(editor, command)
  }
  const prefs = interfacePreference.getSnapshot()
  if (command === 'toggle-outline-hidden-layers') {
    if (editor.interactionActive || editor.state.busy) return true
    const next = editor.state.outlineHiddenLayers === false
    editor.set({ outlineHiddenLayers: next })
    editor.notify(OUTLINE_OPTION_COPY[prefs.locale][next ? 'hiddenOn' : 'hiddenOff'], { key: 'outlineHiddenLayers', enabled: next })
    return true
  }
  if (command === 'toggle-outline-object-bounds') {
    if (editor.interactionActive || editor.state.busy) return true
    const next = !editor.state.outlineObjectBounds
    editor.set({ outlineObjectBounds: next })
    editor.notify(OUTLINE_OPTION_COPY[prefs.locale][next ? 'boundsOn' : 'boundsOff'], { key: 'outlineObjectBounds', enabled: next })
    return true
  }
  if (command === 'show-layers-panel' || command === 'show-assets-panel' || command === 'show-design-panel' || command === 'show-prototype-panel') {
    runChromeCommand(command)
    return true
  }
  if (command === 'toggle-variables-panel') {
    if (!editor.interactionActive && !editor.state.busy) requestOpenPanel('toggle-variables')
    return true
  }
  if (command === 'toggle-memory-usage') {
    if (!editor.interactionActive && !editor.state.busy) requestOpenPanel('memory-usage')
    return true
  }
  if (command === 'find-next' || command === 'find-previous') {
    if (!editor.interactionActive && !editor.state.busy) {
      requestLayerFindStep(command === 'find-next' ? 1 : -1)
    }
    return true
  }
  if (command === 'increase-text-indentation' || command === 'decrease-text-indentation') {
    applySelectionTextIndentation(editor, command === 'increase-text-indentation' ? 1 : -1)
    return true
  }
  if (command === 'rotate-layer-cw') {
    applyStepRotation(editor, 1)
    return true
  }
  if (command === 'rotate-layer-ccw') {
    applyStepRotation(editor, -1)
    return true
  }
  if (command === 'rotate-layer-cw-large') {
    applyStepRotation(editor, 15)
    return true
  }
  if (command === 'rotate-layer-ccw-large') {
    applyStepRotation(editor, -15)
    return true
  }
  return false
}
