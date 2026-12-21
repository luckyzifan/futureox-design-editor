import type { DesignNode, Kind } from '../../model'
import { PluginApiError } from './errors'
import { boolean } from './value-guards'

export type FigmaMaskType = 'ALPHA' | 'VECTOR' | 'LUMINANCE'
export type FigmaMaskWorking = {
  kind: Kind
  mask?: boolean
  maskType?: DesignNode['maskType']
}

/** Figma `BlendMixin` membership: SECTION and SLICE expose neither mask property. */
export function supportsFigmaMask(kind: Kind): boolean {
  return kind !== 'slice' && kind !== 'section'
}

function assertFigmaMaskTarget(kind: Kind, key: string): void {
  if (!supportsFigmaMask(kind)) {
    throw new PluginApiError('invalid_kind', `${key} is not available on ${kind} nodes`)
  }
}

/** Figma defaults every BlendMixin node's maskType to ALPHA, even when not a mask. */
export function figmaMaskType(node: Pick<DesignNode, 'maskType'>): FigmaMaskType {
  if (node.maskType === 'luminance') return 'LUMINANCE'
  if (node.maskType === 'outline' || node.maskType === 'shape') return 'VECTOR'
  return 'ALPHA'
}

export function parseFigmaMaskType(value: unknown): NonNullable<DesignNode['maskType']> {
  if (value === 'ALPHA') return 'alpha'
  if (value === 'LUMINANCE') return 'luminance'
  // Current Figma typings name the geometry mask VECTOR; OUTLINE is its legacy alias.
  if (value === 'VECTOR' || value === 'OUTLINE') return 'outline'
  throw new PluginApiError('invalid_value', 'maskType must be ALPHA, VECTOR, or LUMINANCE')
}

/**
 * Eager, fail-closed validation and patch assembly for Figma `isMask`/`maskType`.
 * Returns false for unrelated keys so applyAssignment keeps its single error path.
 */
export function applyFigmaMaskAssignment(
  working: FigmaMaskWorking,
  key: string,
  value: unknown,
  patch: Record<string, unknown>,
): boolean {
  if (key !== 'isMask' && key !== 'maskType') return false
  assertFigmaMaskTarget(working.kind, key)
  if (key === 'isMask') {
    const enabled = boolean(value, 'isMask')
    working.mask = enabled
    patch.mask = enabled
    if (enabled) {
      working.maskType ??= 'alpha'
      patch.maskType = working.maskType
    }
    return true
  }
  const maskType = parseFigmaMaskType(value)
  working.maskType = maskType
  patch.maskType = maskType
  return true
}
