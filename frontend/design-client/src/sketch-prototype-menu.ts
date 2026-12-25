import entries from '../../design-desktop/src/sketch-prototype-menu.json'
import { jumpToNode } from './canvas-navigation'
import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import type { DesignDocument } from './model'
import { assignFixedToViewport, type Interaction, type PrototypeAction, type PrototypeTransitionStyle } from './prototype'
import { outerPrototypeFrame } from './prototype-flows'
import { normalizePrototypeKey } from './prototype-triggers'
import { SKETCH_BACK_CURVES, sketchFlowOverlay, setSketchFlowOverlay, sketchOverlay } from './sketch-overlay'
import { isSketchAutoLink, nextSketchFrame } from './sketch-auto-link'
import { sketchNavigationIndex, sketchPrimaryInteraction, sketchWireSources } from './sketch-prototype-actions'
import { sketchViewport, writeSketchViewport } from './sketch-prototype-viewport'
import { sketchVisibility, setSketchVisibility } from './sketch-visibility'

export type SketchPrototypeEdit = keyof typeof entries
export function sketchPrototypeLabels(command: SketchPrototypeEdit) {
  const [, zh, en] = entries[command]
  return { zh, en }
}
export const sketchPrototypeEditIds = Object.keys(entries) as SketchPrototypeEdit[]
export const sketchPrototypeMenuRows = sketchPrototypeEditIds.map(command => {
  const [category, zh, en] = entries[command]
  const visibility = category === 'visibilityTrigger', viewport = category === 'viewport'
  return { command, layout: 'sketch' as const, group: 'prototype' as const,
    zh: (visibility ? '可见性 · ' : viewport ? '滚动视口 · ' : '') + zh,
    en: (visibility ? 'Visibility · ' : viewport ? 'Scroll Viewport · ' : '') + en }
})
export function isSketchPrototypeEdit(command: string): command is SketchPrototypeEdit {
  return Object.hasOwn(entries, command)
}

export function setSketchTrigger(event: Interaction, trigger: Interaction['trigger']) {
  event.trigger = trigger
  if (trigger === 'after-delay') event.delayMs ??= 500
  else delete event.delayMs
  if (trigger === 'key') event.key = normalizePrototypeKey(event.key) ?? 'Enter'
  else delete event.key
  if (trigger !== 'while-hovering' && trigger !== 'while-pressing') delete event.endActions
}

export function setSketchAnimation(action: PrototypeAction, type: PrototypeTransitionStyle | 'smart', native = true) {
  const wasInstant = action.transitionStyle === 'none'
  if (type === 'smart') {
    delete action.transitionStyle
    action.transitionShouldSmartAnimate = true
  } else {
    action.transitionStyle = type
    delete action.transitionShouldSmartAnimate
  }
  if (type === 'none') {
    delete action.durationMs
    delete action.easingCurve
    delete action.transitionShouldSmartAnimate
  } else {
    // Materialize the default for native Flow.duration when switching
    // from Instant. An explicitly authored zero otherwise remains zero.
    if (native && (action.durationMs == null || wasInstant && action.durationMs === 0)) action.durationMs = 300
  }
}

function navigation(doc: DesignDocument, id: string) {
  const event = sketchPrimaryInteraction(doc.prototype?.interactions[id], id)
  return { event, action: event?.actions[sketchNavigationIndex(event)] }
}

function destination(doc: DesignDocument, id: string) {
  const { action } = navigation(doc, id)
  return isSketchAutoLink(action, id) ? nextSketchFrame(doc, id) : action?.target
}

/** Admission is shared with the keyboard command bar. Do not edit only the
 * valid portion of a mixed selection, or change an unrelated interaction. */
export function canEditSketchPrototype(editor: Editor, command: SketchPrototypeEdit) {
  if (editor.interactionActive || editor.state.busy) return false
  const ids = sketchWireSources(editor), { doc } = editor.state
  if (!ids.length) return false
  if (command === 'sketch-go-to-target') return ids.length === 1 && !!destination(doc, ids[0])
  const [category] = entries[command]
  return ids.every(id => {
    const outer = outerPrototypeFrame(doc, id, editor.parentMap())
    if (category === 'scroll') return doc.nodes[id].kind === 'frame'
    if (category === 'viewport') return id === outer
    if (category === 'fixed' || category === 'visibility') return !!outer && outer !== id
    if (category === 'visibilityTrigger') {
      const rule = sketchVisibility(doc, id)
      return !!rule && rule.mode !== 'toggle'
    }
    const { action } = navigation(doc, id)
    if (!action) return false
    if (command === 'sketch-trigger-toggle') return !!action.target && !!sketchOverlay(doc, doc.nodes[action.target])
    if (category === 'remove' || category === 'trigger') return true
    const animatedAction = action.kind === 'navigate' || action.kind === 'overlay' || action.kind === 'back'
    if (command === 'sketch-animation-smart') return action.kind === 'navigate' || action.kind === 'back'
    if (category === 'animation' || category === 'slide') return animatedAction
    if (category === 'easing') return animatedAction && action.transitionStyle !== 'none'
    return action.kind === 'navigate'
  })
}

export function editSketchPrototype(editor: Editor, command: SketchPrototypeEdit) {
  const { uiMode, locale } = interfacePreference.getSnapshot()
  if (uiMode !== 'sketch' || !canEditSketchPrototype(editor, command)) return
  const ids = sketchWireSources(editor)
  if (command === 'sketch-go-to-target') {
    const id = destination(editor.state.doc, ids[0])!
    const host = globalThis.document?.querySelector<HTMLElement>('[data-testid="canvas"]')
    jumpToNode(editor, id, { width: host?.clientWidth || 800, height: host?.clientHeight || 600 })
    return
  }
  const pinned = ids.some(id => !editor.state.doc.nodes[id].fixedToViewport)
  const preserve = ids.some(id => !navigation(editor.state.doc, id).action?.transitionPreserveScroll)
  editor.change(entries[command][1], doc => {
    for (const id of ids) {
      const node = doc.nodes[id], { event, action } = navigation(doc, id)
      if (entries[command][0] === 'trigger') {
        const options = sketchFlowOverlay(doc, node), toggle = command === 'sketch-trigger-toggle'
        if (toggle || options?.toggle) setSketchFlowOverlay(doc, node, { ...options, toggle })
      }
      switch (command) {
        case 'sketch-trigger-toggle':
        case 'sketch-trigger-tap': setSketchTrigger(event!, 'click'); break
        case 'sketch-trigger-hover': setSketchTrigger(event!, 'hover'); break
        case 'sketch-trigger-press': setSketchTrigger(event!, 'mouse-down'); break
        case 'sketch-animation-instant': setSketchAnimation(action!, 'none'); break
        case 'sketch-animation-dissolve': setSketchAnimation(action!, 'dissolve'); break
        case 'sketch-animation-smart': setSketchAnimation(action!, 'smart'); break
        case 'sketch-slide-right': setSketchAnimation(action!, 'slide-right'); break
        case 'sketch-slide-left': setSketchAnimation(action!, 'slide-left'); break
        case 'sketch-slide-top': setSketchAnimation(action!, 'slide-top'); break
        case 'sketch-slide-bottom': setSketchAnimation(action!, 'slide-bottom'); break
        case 'sketch-easing-linear': action!.easingCurve = 'linear'; break
        case 'sketch-easing-in': action!.easingCurve = 'ease-in'; break
        case 'sketch-easing-out': action!.easingCurve = 'ease-out'; break
        case 'sketch-easing-in-out': action!.easingCurve = 'ease-in-out'; break
        case 'sketch-easing-back-in': action!.easingCurve = SKETCH_BACK_CURVES.in; break
        case 'sketch-easing-back-out': action!.easingCurve = SKETCH_BACK_CURVES.out; break
        case 'sketch-easing-back-both': action!.easingCurve = SKETCH_BACK_CURVES.both; break
        case 'sketch-preserve-scroll':
          action!.transitionPreserveScroll = preserve
          // Reset wins over preserve during playback; enabling the native
          // Sketch option must clear a stale opposing rule.
          if (preserve) delete action!.transitionResetScrollPosition
          break
        case 'sketch-scroll-none': node.prototypeOverflow = 'none'; break
        case 'sketch-scroll-vertical': node.prototypeOverflow = 'vertical'; node.clip = true; break
        case 'sketch-scroll-horizontal': node.prototypeOverflow = 'horizontal'; node.clip = true; break
        case 'sketch-scroll-both': node.prototypeOverflow = 'both'; node.clip = true; break
        case 'sketch-scroll-fixed': assignFixedToViewport(node, pinned, doc); break
        case 'sketch-viewport-frame': writeSketchViewport(doc, id); break
        case 'sketch-viewport-custom':
          if (!node.prototypeOverflow || node.prototypeOverflow === 'none') { node.prototypeOverflow = 'vertical'; node.clip = true }
          if (!sketchViewport(doc, node))
            writeSketchViewport(doc, id, { name: locale === 'en' ? 'Custom' : '自定义', width: node.width, height: node.height })
          break
        case 'sketch-visibility-show':
        case 'sketch-visibility-hide':
        case 'sketch-visibility-toggle': {
          const mode = command === 'sketch-visibility-show' ? 'show' : command === 'sketch-visibility-hide' ? 'hide' : 'toggle'
          setSketchVisibility(doc, id, { mode, trigger: sketchVisibility(doc, id)?.trigger ?? 'hover' })
          break
        }
        case 'sketch-visibility-hover':
        case 'sketch-visibility-press':
        case 'sketch-visibility-both': {
          const trigger = command === 'sketch-visibility-press' ? 'press' : command === 'sketch-visibility-hover' ? 'hover' : 'both'
          setSketchVisibility(doc, id, { ...sketchVisibility(doc, id)!, trigger })
          break
        }
        case 'sketch-remove-interaction': {
          setSketchFlowOverlay(doc, node)
          const interactions = doc.prototype!.interactions
          event!.actions.splice(sketchNavigationIndex(event), 1)
          if (!event!.actions.length && !event!.endActions?.length) {
            interactions[id].splice(interactions[id].indexOf(event!), 1)
            if (!interactions[id].length) delete interactions[id]
          }
          break
        }
      }
    }
  })
}
