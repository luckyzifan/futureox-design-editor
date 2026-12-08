/**
 * Single-rAF shared animation scheduler for decorative UI placeholders and
 * micro-animations (AI generation cards, asset loaders, panel transitions).
 *
 * Enforces three hard gates so UI chrome animations never steal frame budget
 * from 120Hz canvas pan/zoom/drag:
 * 1. Viewport visibility (`ticket.setVisible(false)` stops driving the item).
 * 2. Host pause gates: hidden tab (`setPageHidden(true)`) OR active canvas
 *    gesture (`setCanvasInteracting(true)`) halts the loop immediately.
 * 3. Hard active concurrency cap (`maxAnimating`, default 8) + FPS throttle
 *    (`fps`, default 30) with instant first-frame resume (`last = -1`).
 */

export const DEFAULT_UI_ANIMATION_FPS = 30
export const DEFAULT_MAX_ANIMATING_SURFACES = 8

export interface AnimationFrameHost {
  requestFrame(callback: (timestampMs: number) => void): number
  cancelFrame(handle: number): void
}

export interface AnimationTicket {
  setVisible(visible: boolean): void
  release(): void
}

export interface AnimationSchedulerStats {
  readonly registered: number
  readonly animating: number
  readonly ticking: boolean
  readonly paused: boolean
  readonly fps: number
  readonly maxAnimating: number
}

export interface SharedAnimationScheduler {
  join(draw: (seconds: number) => void): AnimationTicket
  setPageHidden(hidden: boolean): void
  setCanvasInteracting(interacting: boolean): void
  stats(): AnimationSchedulerStats
}

interface Member {
  draw: (seconds: number) => void
  visible: boolean
}

export function createSharedAnimationScheduler(
  host: AnimationFrameHost,
  options: { fps?: number; maxAnimating?: number } = {},
): SharedAnimationScheduler {
  const fps = options.fps ?? DEFAULT_UI_ANIMATION_FPS
  const maxAnimating = options.maxAnimating ?? DEFAULT_MAX_ANIMATING_SURFACES
  if (!Number.isFinite(fps) || fps <= 0 || fps > 120) {
    throw new RangeError(`Invalid animation scheduler fps: ${fps}`)
  }
  if (!Number.isSafeInteger(maxAnimating) || maxAnimating < 1 || maxAnimating > 64) {
    throw new RangeError(`Invalid animation scheduler maxAnimating: ${maxAnimating}`)
  }

  const members: Member[] = []
  let pageHidden = false
  let canvasInteracting = false
  let handle = 0
  let ticking = false
  let lastSeconds = -1

  function isPaused(): boolean {
    return pageHidden || canvasInteracting
  }

  function activeMembers(): Member[] {
    const out: Member[] = []
    for (const member of members) {
      if (!member.visible) continue
      out.push(member)
      if (out.length >= maxAnimating) break
    }
    return out
  }

  function sync(): void {
    const shouldTick = !isPaused() && activeMembers().length > 0
    if (shouldTick === ticking) return
    if (shouldTick) {
      ticking = true
      handle = host.requestFrame(frame)
    } else {
      host.cancelFrame(handle)
      handle = 0
      ticking = false
      // Draw immediately on next resume instead of waiting 1/fps seconds.
      lastSeconds = -1
    }
  }

  function frame(ms: number): void {
    ticking = false
    handle = 0
    const seconds = ms / 1000
    if (lastSeconds < 0 || seconds - lastSeconds >= 1 / fps - 1e-6) {
      lastSeconds = seconds
      for (const member of activeMembers()) {
        member.draw(seconds)
      }
    }
    sync()
  }

  return {
    join(draw) {
      const member: Member = { draw, visible: false }
      members.push(member)
      return {
        setVisible(visible) {
          if (member.visible === visible) return
          member.visible = visible
          sync()
        },
        release() {
          const idx = members.indexOf(member)
          if (idx < 0) return
          members.splice(idx, 1)
          sync()
        },
      }
    },

    setPageHidden(hidden) {
      if (pageHidden === hidden) return
      pageHidden = hidden
      sync()
    },

    setCanvasInteracting(interacting) {
      if (canvasInteracting === interacting) return
      canvasInteracting = interacting
      sync()
    },

    stats() {
      const paused = isPaused()
      return {
        registered: members.length,
        animating: paused ? 0 : activeMembers().length,
        ticking,
        paused,
        fps,
        maxAnimating,
      }
    },
  }
}

const browserAnimationHost: AnimationFrameHost = {
  requestFrame(callback) {
    return typeof requestAnimationFrame === 'function' ? requestAnimationFrame(callback) : 0
  },
  cancelFrame(handle) {
    if (handle && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle)
  },
}

export const sharedUiAnimationScheduler = createSharedAnimationScheduler(browserAnimationHost)

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => {
    sharedUiAnimationScheduler.setPageHidden(document.visibilityState === 'hidden')
  })
}
