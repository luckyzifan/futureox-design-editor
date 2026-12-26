import type { Editor } from './engine'
import { dispatchEditorCommand, type EditorCommand } from './editor-commands'
import { isChromeCommand, runChromeCommand } from './chrome-commands'
import { lockedSelectionIds } from './canvas-menu-model'
import { modalOwnsKeyboard, editableOwnsKeyboard, nativeFormControlOwnsKeyboard, observeFocusModality } from './modal-keyboard'
export { nativeFormControlOwnsKeyboard, observeFocusModality }
import { requestCommandSearch } from './command-search-session'
import { requestLayerFind } from './layer-find-session'
import { recordShortcutUse, requestShortcutReference } from './shortcut-reference-session'
import { canResizeKeepingContents, isDimensionNudgeCommand } from './canvas-workflow-shortcuts'
import { resolveShortcut, shortcutContextForLayout, shortcutPlatform, type ShortcutBinding, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { getShortcutProfile, isShortcutProfileExplicit } from './shortcut-preference'
import { applyFigmaTextShortcut, figmaTextCommandRepeats, isFigmaTextCommand } from './figma-text-shortcuts'
import { applyWholeTextStyle, styleTextRange } from './text'
import { applyCanvasBoldItalicToggle } from './font-style-toggle'
import { commitPendingEdits } from './pending-edits'
import { interfacePreference } from './interface-preference'
import { useNumberKeysForOpacity } from './figma-preferences'
import { requestSketchWorkspaceAction } from './sketch-workspace-actions'
import { sketchLayoutShown } from './sketch-canvas-grids'
import { sketchPathAction } from './sketch-path-commands'
import { startOrResumeAgentSession, openAgentDock, toggleAgentDock } from './design-ai/design-agent-dock'
import { paintRowOwnsKeyboard } from './paint-row-keyboard'
import { boardShortcutContext } from './board-tools'
import { vectorEditShortcutActive } from './figma-vector-edit'
import { beginSketchActualSizePreview } from './sketch-actual-size-preview'
import { figmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { figmaDrawMode, setFigmaDrawMode } from './figma-toolbelt'
import { cancelToolActivation } from './tool-activation'
import { selectionHasOpenVectorPath } from './vector-multi-edit'
import { cancelComponentPlacement } from './component-placement'
import { unbindNodeBindings } from './node-binding-unbind'
import { canConvertSelectionToSlot } from './component-slot-commands'
export function resolveEditorShortcut(editor: Editor, event: ShortcutKey, context: ShortcutContext): ShortcutBinding | null {
  const state = editor.state
  const contextual: ShortcutContext = {
    ...context,
    ...(context.vectorEdit === undefined && context.uiMode === 'figma' &&
      vectorEditShortcutActive(state.tool, state.editingVertex, state.editingVertices, state.vectorEditLatched) ? { vectorEdit: true } : {}),
    ...(context.figjam === undefined && context.uiMode !== 'sketch' && context.profile === 'figma-like'
      ? { figjam: boardShortcutContext(state.tool, state.selection, state.doc) } : {}),
  }
  const binding = resolveShortcut(event, contextual)
  if (!binding && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
      !event.getModifierState?.('AltGraph') && context.uiMode === 'sketch' &&
      editor.state.selection.length > 0 && !editor.state.busy && !editor.interactionActive &&
      event.shiftKey && !event.altKey && (event.code === 'KeyO' || event.key.toLowerCase() === 'o')) {
    const primary = context.platform === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
    // File > Open is display-only in the Sketch native menu. Keep the chord
    // available for opening files when nothing is selected, but when a layer
    // is selected it outlines that selection like the menu command (#4802).
    if (primary) return { command: 'outline-stroke', combo: 'Mod+Shift+O', physicalCode: 'KeyO' }
  }
  if (binding?.command === 'convert-to-slot' && !canConvertSelectionToSlot(editor)) return null
  if (binding?.command === 'join-paths' && editor.state.tool !== 'vector') return null
  if (binding?.command === 'set-tool-marquee' && editor.state.tool === 'vector') {
    if (context.uiMode === 'sketch' && selectionHasOpenVectorPath(editor.state.doc, editor.state.selection, true)) return null
    return { ...binding, command: 'set-tool-cut' }
  }
  // Sketch also assigns this chord to a large frame crop. A nested frame uses
  // Move to Parent; only top-level frames keep the crop/resize chord.
  if (context.uiMode === 'sketch' && binding?.preserveFrameContents && binding.command === 'resize-height-decrease-large'
      && editor.state.selection.some(id => editor.parentMap().get(id) !== editor.state.page))
    return { command: 'sketch-move-up', combo: binding.combo }
  if (binding?.command === 'close-path' && context.uiMode === 'sketch' &&
      sketchPathAction(editor) !== 'close') return null
  return binding
}

export function shortcutTargetOwnsKeyboard(target: EventTarget | null, keyEvent?: Parameters<typeof paintRowOwnsKeyboard>[1]): boolean {
  const recorder = (target as Element | null)?.closest?.('input[readonly][data-prototype-key-recorder]')
  const recorderShortcut = !!keyEvent && (keyEvent.metaKey || keyEvent.ctrlKey) && !!recorder?.hasAttribute?.('data-prototype-key-recorder')
  return (!recorderShortcut && editableOwnsKeyboard(target)) || modalOwnsKeyboard(target) || paintRowOwnsKeyboard(target, keyEvent)
}

export type CanvasRichTextToggle = 'toggle-text-bold' | 'toggle-text-italic' | 'toggle-text-strikethrough'
export function isCanvasRichTextToggle(action: string): action is CanvasRichTextToggle {
  return action === 'toggle-text-bold' || action === 'toggle-text-italic' || action === 'toggle-text-strikethrough'
}
function selectedEditableTextIds(editor: Editor): string[] {
  return editor.state.selection.filter(id => {
    const node = editor.state.doc.nodes[id]
    return !!node && node.kind === 'text' && !node.locked
  })
}
function fullRangeHasFlag(textLength: number, runs: readonly { start: number; end: number; italic?: boolean; strikethrough?: boolean }[] | undefined, flag: 'italic' | 'strikethrough'): boolean {
  if (textLength <= 0) return false
  let cursor = 0
  for (const run of [...(runs ?? [])].sort((a, b) => a.start - b.start)) {
    if (run.end <= cursor) continue
    if (run.start > cursor || !run[flag]) return false
    cursor = Math.min(textLength, run.end)
    if (cursor >= textLength) return true
  }
  return false
}
export function applyCanvasTextFormatShortcut(editor: Editor, command: CanvasRichTextToggle): boolean {
  if (editor.readOnly || (interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode()) || editor.state.busy || editor.interactionActive) return false
  const ids = selectedEditableTextIds(editor)
  if (!ids.length) return false
  const { doc, version } = editor.state
  if (command === 'toggle-text-bold') {
    return applyCanvasBoldItalicToggle(editor, ids, 'bold', '切换加粗')
  }
  if (command === 'toggle-text-italic') {
    return applyCanvasBoldItalicToggle(editor, ids, 'italic', '切换斜体')
  }
  const nonEmptyIds = ids.filter(id => doc.nodes[id].text.length > 0)
  if (!nonEmptyIds.length) return false
  const flag = 'strikethrough'
  const allActive = nonEmptyIds.every(id => fullRangeHasFlag(doc.nodes[id].text.length, doc.nodes[id].textRuns, flag))
  editor.update(nonEmptyIds, node => {
    if (node.text.length > 0) styleTextRange(node, 0, node.text.length, { [flag]: !allActive })
  }, '切换删除线')
  return editor.state.version !== version
}

// Consecutive digits are a percentage only while the same edit owner is current.
const opacityDigits = new WeakMap<Editor, {
  digit: number
  selection: readonly string[]
  version: number
  session: number
  page: string
  time: number
  committed: boolean
}>()
const OPACITY_DIGIT_INTERVAL_MS = 500

export function applyOpacityDigit(editor: Editor, digit: number) {
  const prefs = interfacePreference.getSnapshot()
  if (editor.readOnly || (prefs.uiMode === 'figma' && figmaDevMode()) || !useNumberKeysForOpacity(prefs)) {
    opacityDigits.delete(editor)
    return false
  }
  if (editor.state.tool !== 'select' || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return false
  const ids = editor.topSelection()
  if (!ids.length) return false
  const { selection, version, page } = editor.state
  const session = editor.sessionGeneration, now = performance.now(), previous = opacityDigits.get(editor)
  const pair = previous && previous.selection === selection && previous.version === version &&
    previous.session === session && previous.page === page && now - previous.time <= OPACITY_DIGIT_INTERVAL_MS
  const percent = pair ? previous.digit * 10 + digit : digit === 0 ? 100 : digit * 10
  // Only amend when the first digit actually pushed its own opacity undo entry.
  // Otherwise typing `0` `0` on a 100% layer would overwrite the prior unrelated edit (#4983).
  const amend = Boolean(pair && previous.committed)
  editor.update(ids, node => {
    node.opacity = percent / 100
    unbindNodeBindings(node, ['opacity'])
  }, '设置图层不透明度', undefined, amend)
  const committed = editor.state.version !== version
  if (pair) opacityDigits.delete(editor)
  else opacityDigits.set(editor, { digit, selection: editor.state.selection, version: editor.state.version, session, page, time: now, committed })
  return true
}

/** Sketch Deselect keeps working when a non-modal panel/input owns the
 * keyboard; modal dialogs still reject the chord in dispatchEditorShortcut. */
export function dispatchOwnedKeyboardDeselect(editor: Editor, event: KeyboardEvent, desktop: boolean): boolean {
  const uiMode = interfacePreference.getSnapshot().uiMode
  if (uiMode !== 'sketch') return false
  const context: ShortcutContext = {
    profile: getShortcutProfile(), platform: shortcutPlatform(), desktop, uiMode,
    profileExplicit: isShortcutProfileExplicit(),
  }
  if (resolveEditorShortcut(editor, event, context)?.command !== 'sketch-deselect') return false
  void dispatchEditorShortcut(editor, event, context)
  return true
}

/** Runs the same command dispatcher as toolbar and context-menu actions. */
export async function dispatchEditorShortcut(editor: Editor, event: ShortcutKey & { target: EventTarget | null; preventDefault(): void }, context: ShortcutContext): Promise<boolean> {
  const layout = shortcutContextForLayout(context)
  const ownsKeyboard = shortcutTargetOwnsKeyboard(event.target, event)
  if (ownsKeyboard) {
    const special = modalOwnsKeyboard(event.target) ? null : resolveEditorShortcut(editor, event, layout)
    if (special?.command !== 'sketch-deselect') { opacityDigits.delete(editor); return false }
  }
  const binding = resolveEditorShortcut(editor, event, layout)
  if (binding?.command === 'opacity-digit') {
    if (event.repeat || !applyOpacityDigit(editor, Number(binding.combo))) return false
    event.preventDefault()
    recordShortcutUse(binding)
    return true
  }
  if (binding) opacityDigits.delete(editor)
  if (!binding) return false
  const action = binding.command
  if (action === 'sketch-deselect') {
    if (!event.repeat && !editor.state.busy && !editor.interactionActive) {
      editor.clearSelection()
      recordShortcutUse(binding)
    }
    event.preventDefault()
    return true
  }
  if (action === 'toggle-dev-mode') {
    if (!event.repeat && !editor.interactionActive && !editor.state.busy && commitPendingEdits(editor)) {
      const next = !figmaDevMode()
      if (next) {
        cancelComponentPlacement(editor)
        cancelToolActivation(editor)
        setFigmaDrawMode(false)
        editor.set({ tool: 'select', frameCrop: null, editingVertex: null, editingVertices: [] })
      }
      setFigmaDevMode(next)
      recordShortcutUse(binding)
    }
    event.preventDefault()
    return true
  }
  if (action === 'toggle-figma-draw') {
    if (!event.repeat && !editor.interactionActive && !editor.state.busy && commitPendingEdits(editor)) {
      const next = !figmaDrawMode()
      if (next) {
        cancelComponentPlacement(editor)
        setFigmaDevMode(false)
      }
      setFigmaDrawMode(next)
      recordShortcutUse(binding)
    }
    event.preventDefault()
    return true
  }
  if (isFigmaTextCommand(action)) {
    if ((event.repeat && !figmaTextCommandRepeats(action)) || editor.state.busy || editor.interactionActive) {
      event.preventDefault()
      return true
    }
    if (!applyFigmaTextShortcut(editor, action)) return false
    event.preventDefault()
    if (!event.repeat) recordShortcutUse(binding)
    return true
  }
  if (isCanvasRichTextToggle(action)) {
    if (!selectedEditableTextIds(editor).length) return false
    if (event.repeat || editor.state.busy || editor.interactionActive) {
      event.preventDefault()
      return true
    }
    if (!applyCanvasTextFormatShortcut(editor, action)) return false
    event.preventDefault()
    recordShortcutUse(binding)
    return true
  }
  if ((action === 'set-tool-cut' || action === 'smooth-join') && editor.state.tool !== 'vector') return false
  // The canvas distinguishes tapping X from holding it across pointer input.
  if (action === 'set-tool-marquee') return false
  if (action === 'keyboard-box-select' || binding.preserveFrameContents &&
      (!isDimensionNudgeCommand(action) || !canResizeKeepingContents(editor, action))) return false
  if (isChromeCommand(action)) {
    event.preventDefault()
    if (!event.repeat && !editor.interactionActive && !editor.state.busy) {
      recordShortcutUse(binding)
      runChromeCommand(action)
    }
    return true
  }
  event.preventDefault()
  if (action === 'preview-actual-size') {
    if (!event.repeat && !editor.interactionActive && !editor.state.busy) {
      recordShortcutUse(binding)
      beginSketchActualSizePreview(editor, { code: event.code, key: event.key })
    }
    return true
  }
  if (!event.repeat && !editor.interactionActive && !editor.state.busy) recordShortcutUse(binding)
  if (action === 'open-command-search' || action === 'open-quick-insert' || action === 'open-sketch-components' || action === 'open-layer-find' || action === 'open-layer-find-replace' || action === 'open-shortcut-reference') {
    if (!event.repeat && !editor.interactionActive) {
      if (action === 'open-command-search') requestCommandSearch(event.target)
      else if (action === 'open-quick-insert' || action === 'open-sketch-components') requestCommandSearch(event.target, 'components')
      else if (action === 'open-layer-find') requestLayerFind(event.target)
      else if (action === 'open-layer-find-replace') requestLayerFind(event.target, editor.readOnly || (interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode()) ? 'find' : 'replace')
      else requestShortcutReference(event.target)
    }
    return true
  }
  if (action === 'open-agent-entry') {
    // Figma's ⌘↵ beside the canvas opens the file assistant with the current
    // layer context. It is not a document edit, so it never creates history.
    if (!event.repeat && !editor.interactionActive && !editor.state.busy && commitPendingEdits(editor)) {
      openAgentDock({ pageId: editor.state.page, send: false })
    }
    return true
  }
  if (action === 'sketch-show-comments' || action === 'sketch-include-resolved') {
    if (!event.repeat && !editor.interactionActive && !editor.state.busy) {
      const option = action === 'sketch-show-comments' ? 'sketchComments' : 'sketchResolved'
      interfacePreference.set({ [option]: !interfacePreference.getSnapshot()[option] })
    }
    return true
  }
  if (action === 'sketch-focus-layers' || action === 'sketch-collapse-layers') {
    if (!event.repeat && !editor.interactionActive && !editor.state.busy) requestSketchWorkspaceAction(editor, action)
    return true
  }
  if (action === 'sketch-toggle-agents' || action === 'sketch-start-agent-session' || action === 'sketch-show-prototyping') {
    if (!event.repeat && !editor.interactionActive && !editor.state.busy) {
      if (action === 'sketch-show-prototyping') {
        interfacePreference.set({ sketchPrototyping: !interfacePreference.getSnapshot().sketchPrototyping })
      } else if (action === 'sketch-toggle-agents') {
        if (!requestSketchWorkspaceAction(editor, 'toggle-agents')) toggleAgentDock()
      } else if (!requestSketchWorkspaceAction(editor, 'start-agent-session')) {
        startOrResumeAgentSession()
      }
    }
    return true
  }
  if (action === 'toggle-layout-guides' || action === 'toggle-overview' || action === 'toggle-pixel-grid' || action === 'toggle-pixel-preview' || action === 'toggle-pixel-snapping' || action === 'toggle-grid' || action === 'toggle-rulers') {
    if (!event.repeat && (action === 'toggle-pixel-preview' || !editor.interactionActive)) {
      if (action === 'toggle-pixel-grid') editor.set({ pixelGrid: !editor.state.pixelGrid })
      else if (action === 'toggle-pixel-preview') {
        const current = editor.state
        editor.set({ pixelPreview: current.pixelPreview ? 0 : current.lastPixelPreview })
      }
      else if (action === 'toggle-grid') editor.set({ grid: !editor.state.grid })
      else if (action === 'toggle-rulers') editor.set({ rulers: !editor.state.rulers })
      else if (action === 'toggle-overview') editor.set({ showOverview: !editor.state.showOverview })
      else if (action === 'toggle-pixel-snapping') editor.set({ snapPixels: !editor.state.snapPixels })
      else editor.set({ showAuthoredLayout: (layout.uiMode ?? interfacePreference.getSnapshot().uiMode) === 'sketch'
        ? !sketchLayoutShown(editor) : editor.state.showAuthoredLayout === false })
    }
    return true
  }
  // Consume held destructive chords without creating additional history entries.
  if ((event.repeat && !binding.repeat) || editor.state.busy || editor.interactionActive) return true
  if (action === 'select-parent') {
    editor.selectParent()
    return true
  }
  const command: EditorCommand = action === 'toggle-lock' ? (lockedSelectionIds(editor).length ? 'unlock-selection' : 'lock-selection') :
    action === 'toggle-visibility' ? (editor.state.selection.some(id => !editor.state.doc.nodes[id]?.visible) ? 'show-selection' : 'hide-selection') : action
  await dispatchEditorCommand(editor, command, {
    // +/− zoom at the pointer. Fit, 100% and selection zoom must be free to
    // centre the target instead of inheriting a stale pointer anchor.
    zoomAnchor: command === 'zoom-in' || command === 'zoom-out' ? editor.pointerScreen || undefined : undefined,
    shortcutProfile: layout.profile,
    preserveFrameContents: binding.preserveFrameContents,
  })
  return true
}
