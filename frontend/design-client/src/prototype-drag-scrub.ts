import type { DesignDocument } from './model'
import type { PrototypeScrollOffset } from './prototype-history-scroll'
import { kernelLayout } from './kernel/picking'
import { endPrototypeMaintainedTrigger, prototypeDocument, prototypeEase, type PrototypeState } from './prototype'
import { startTransitionClock } from './prototype-motion'

export type PrototypeDragScrub = {
  hotspotId: string
  sourceState: PrototypeState
  targetState: PrototypeState
  startX: number
  startY: number
  lastX: number
  lastY: number
  lastTime: number
  axis: 'x' | 'y' | 'free'
  sign: 1 | -1
  distance: number
  progress: number
  velocity: number
  started: boolean
  departingScroll?: PrototypeScrollOffset
}

/** Drop an already-finished transition so restoring a reverted drag source
 * never replays its earlier entrance animation or previous-screen layer. */
export function withoutInFlightTransition(state: PrototypeState): PrototypeState {
  if (!state.transition && !state.changeToTransition && !state.transitionMs &&
      !state.transitionFrom && !state.transitionStyle && !state.transitionTarget &&
      !state.transitionEasing && !state.transitionSpringParams && !state.transitionFallback &&
      state.transitionSerial === undefined) return state
  return {
    ...state,
    transition: undefined,
    transitionMs: 0,
    transitionEasing: undefined,
    transitionSpringParams: undefined,
    transitionStyle: undefined,
    transitionTarget: undefined,
    transitionFrom: undefined,
    changeToTransition: undefined,
    transitionFallback: undefined,
    transitionSerial: undefined,
  }
}

export type PrototypeDragReleaseOptions = {
  scrub: PrototypeDragScrub
  commit: boolean
  previewState: PrototypeState | null
  committedState: PrototypeState
  settledDoc: DesignDocument
  sourceDoc: DesignDocument
  animationInput: { animationTimeMs?: Record<string, number> } | undefined
  canAnimate: boolean
  captureScroll: () => PrototypeScrollOffset
  scrollElement: HTMLElement | null
  setScrollOffset: (offset: PrototypeScrollOffset) => void
  setDragPreview: (next: PrototypeState | null) => void
  commitState: (next: PrototypeState, scroll: PrototypeScrollOffset) => void
  restoreState: (next: PrototypeState) => void
  lockTransition: () => void
  setClockActive: (active: boolean) => void
  setCancel: (cancel: (() => void) | null) => void
  isCurrentCancel: (cancel: () => void) => boolean
  setProgress: (value: number) => void
  setError: (message: string) => void
}

function restoreScroll(options: PrototypeDragReleaseOptions, departing: PrototypeScrollOffset | undefined) {
  if (!departing) return
  options.setScrollOffset({ ...departing })
  const element = options.scrollElement
  if (!element) return
  if (Math.abs(element.scrollLeft - departing.left) < 0.5 && Math.abs(element.scrollTop - departing.top) < 0.5) return
  element.scrollTo({ left: departing.left, top: departing.top, behavior: 'instant' })
  options.setScrollOffset({ left: element.scrollLeft, top: element.scrollTop })
}

function sourceLayout(options: PrototypeDragReleaseOptions, state: PrototypeState): DesignDocument {
  try {
    return kernelLayout(prototypeDocument(options.sourceDoc, state))
  } catch (layoutError) {
    options.setError(String(layoutError))
    return options.settledDoc
  }
}

/** Complete or rebound a drag scrub at pointer release. State updates stay in
 * the owner; this keeps the commit/revert timing and preview handoff in one
 * place. */
export function releasePrototypeDragScrub(options: PrototypeDragReleaseOptions) {
  const { scrub } = options
  if (options.commit) {
    const targetBase = options.previewState ?? scrub.targetState
    let committed = targetBase
    try {
      const ended = endPrototypeMaintainedTrigger(options.settledDoc, targetBase, scrub.hotspotId, 'while-pressing', options.animationInput)
      // Ending `while-pressing` must not erase the drag's in-flight
      // transition; the drag release owns its completion clock.
      committed = ended.current === targetBase.current && ended !== targetBase ? {
        ...ended,
        transition: targetBase.transition,
        transitionMs: targetBase.transitionMs,
        transitionEasing: targetBase.transitionEasing,
        transitionSpringParams: targetBase.transitionSpringParams,
        transitionStyle: targetBase.transitionStyle,
        transitionTarget: targetBase.transitionTarget,
        transitionFrom: targetBase.transitionFrom,
        transitionSerial: targetBase.transitionSerial,
        changeToTransition: targetBase.changeToTransition,
        transitionFallback: targetBase.transitionFallback,
      } : ended
    } catch (error) {
      options.setError(String(error))
    }
    const currentCommitted = options.committedState
    if (committed.current !== currentCommitted.current &&
        committed.navigation?.serial === currentCommitted.navigation?.serial) {
      committed = {
        ...committed,
        navigation: {
          serial: (currentCommitted.navigation?.serial ?? committed.navigation?.serial ?? 0) + 1,
          preserveScroll: committed.navigation?.preserveScroll ?? false,
        },
      }
    }
    const scroll = scrub.departingScroll ? { ...scrub.departingScroll } : options.captureScroll()
    options.lockTransition()
    options.setDragPreview(null)
    options.commitState(committed, scroll)
    const startP = scrub.progress
    if (startP >= 0.99 || !options.canAnimate) {
      options.setProgress(1)
      return
    }
    const remainingMs = Math.max(80, Math.round((committed.transitionMs || scrub.targetState.transitionMs || 280) * (1 - startP)))
    let cancelCommit: () => void = () => {}
    cancelCommit = startTransitionClock(remainingMs, (t) => {
      if (!options.isCurrentCancel(cancelCommit)) return
      const eased = prototypeEase('ease-out', t)
      options.setProgress(startP + (1 - startP) * eased)
      if (t >= 1) {
        options.setCancel(null)
        options.setClockActive(false)
      }
    })
    options.setCancel(cancelCommit)
    return
  }
  const base = options.committedState
  let restored = base
  try {
    restored = endPrototypeMaintainedTrigger(sourceLayout(options, base), base, scrub.hotspotId, 'while-pressing', options.animationInput)
  } catch (error) {
    options.setError(String(error))
  }
  restored = withoutInFlightTransition(restored)
  if (restored !== base) options.restoreState(restored)
  const startP = scrub.progress
  if (startP <= 0.01 || !options.canAnimate) {
    restoreScroll(options, scrub.departingScroll)
    options.setDragPreview(null)
    options.setProgress(1)
    return
  }
  const revertMs = Math.max(120, Math.round((scrub.targetState.transitionMs || 280) * Math.max(0.4, startP)))
  let cancel: () => void = () => {}
  cancel = startTransitionClock(revertMs, (t) => {
    // A newer navigation cancels the rebound so this stale clock can never
    // pull the preview back to the pre-drag frame.
    if (!options.isCurrentCancel(cancel)) return
    const eased = prototypeEase('spring', t)
    options.setProgress(Math.max(0, startP * (1 - eased)))
    if (t >= 1) {
      options.setCancel(null)
      options.setClockActive(false)
      restoreScroll(options, scrub.departingScroll)
      options.setDragPreview(null)
      options.setProgress(1)
    }
  })
  options.setCancel(cancel)
}
