import type { DesignDocument } from './model'
import type { OverlayPosition } from './prototype'
import { readAuthoredOverlayBackdropConfig } from './prototype-presentation'
import { readSketchNodeBinding } from './sketch-node-bindings'

export const figOverlayFrameSettings = 'figOverlayFrameSettings'
const vendorOrigins = {
  CENTER: 'center', TOP_LEFT: 'top-left', TOP_CENTER: 'top-center', TOP_RIGHT: 'top-right',
  BOTTOM_LEFT: 'bottom-left', BOTTOM_CENTER: 'bottom-center', BOTTOM_RIGHT: 'bottom-right',
} as const
type FrameSettings = {
  overlayPositionType?: keyof typeof vendorOrigins | 'MANUAL'
  overlayBackgroundInteraction?: 'NONE' | 'CLOSE_ON_CLICK_OUTSIDE'
  overlayBackgroundAppearance?: { backgroundType: 'NONE' } | {
    backgroundType: 'SOLID_COLOR'; backgroundColor: { r: number; g: number; b: number; a: number }
  }
}

/** Keep only the destination-frame fields the editor can represent, not the raw layer. */
export function readFigOverlayFields(record: Record<string, unknown>): FrameSettings | undefined {
  const fields: FrameSettings = {}
  const origin = record.overlayPositionType
  if (typeof origin === 'string' && (origin === 'MANUAL' || Object.hasOwn(vendorOrigins, origin))) {
    fields.overlayPositionType = origin as FrameSettings['overlayPositionType']
  }
  const close = record.overlayBackgroundInteraction
  if (close === 'NONE' || close === 'CLOSE_ON_CLICK_OUTSIDE') fields.overlayBackgroundInteraction = close
  const appearance = object(record.overlayBackgroundAppearance)
  if (appearance?.backgroundType === 'NONE') fields.overlayBackgroundAppearance = { backgroundType: 'NONE' }
  else if (appearance?.backgroundType === 'SOLID_COLOR') {
    const c = object(appearance.backgroundColor)
    if (c && unit(c.r) && unit(c.g) && unit(c.b) && unit(c.a)) {
      fields.overlayBackgroundAppearance = {
        backgroundType: 'SOLID_COLOR', backgroundColor: { r: c.r, g: c.g, b: c.b, a: c.a },
      }
    }
  }
  return Object.keys(fields).length ? fields : undefined
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
function unit(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1
}

/** Use only on Open Overlay. Swap inherits the active overlay, not the new target. */
export function resolveFigOverlayPosition(
  document: DesignDocument,
  target: string,
  action: OverlayPosition | undefined,
): OverlayPosition | undefined {
  const node = document.nodes[target]
  if (!node) return action
  const raw = readSketchNodeBinding(document, node, figOverlayFrameSettings)
  if (!raw || raw.length > 512) return action
  let fields: FrameSettings | undefined
  try {
    const entry = object(JSON.parse(raw))
    if (entry) fields = readFigOverlayFields(entry)
  } catch { return action }
  if (!fields) return action
  const origin = fields.overlayPositionType
  const preset = origin && origin !== 'MANUAL' ? vendorOrigins[origin] : 'center'
  const result: OverlayPosition = action ? { ...action } : { origin: preset, padding: 0, background: false }
  const appearance = fields.overlayBackgroundAppearance
  const authored = readAuthoredOverlayBackdropConfig(document, node)
  // A per-connection manual offset has a historical implicit background.
  // Use the frame setting only where present; never replace explicitly authored colors.
  if (action?.backgroundColor === undefined && action?.backgroundOpacity === undefined && action?.background !== false) {
    if (authored) {
      result.background = true
      result.backgroundColor = authored.color
      result.backgroundOpacity = authored.opacity
    } else if (appearance?.backgroundType === 'NONE') result.background = false
    else if (appearance?.backgroundType === 'SOLID_COLOR') {
      result.background = true
      const { r, g, b, a } = appearance.backgroundColor
      result.backgroundColor = '#' + [r, g, b].map(channel => Math.round(channel * 255).toString(16).padStart(2, '0')).join('')
      result.backgroundOpacity = a
    }
  }
  if (result.closeOnOutsideClick === undefined) {
    if (authored) result.closeOnOutsideClick = authored.closeOnOutsideClick
    else if (fields.overlayBackgroundInteraction !== undefined) {
      result.closeOnOutsideClick = fields.overlayBackgroundInteraction === 'CLOSE_ON_CLICK_OUTSIDE'
    }
  }
  return result
}
