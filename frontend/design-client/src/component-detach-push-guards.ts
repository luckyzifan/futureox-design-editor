/** Shared detach metadata retention and push-to-main lock guards for components.ts. */
import { emptySystem } from './design-system'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode } from './model'
import { localizedRuntimeError } from './runtime-error-i18n'
import {
  readSketchNodeBinding,
  setSketchNodeBinding,
} from './sketch-node-bindings'

const DETACHED_NODE_BINDING_KEYS = [
  'sketchInferredGroupLayout',
  'sketchSmartLayout',
  'sketchSourceHotspot',
  'sketchFlowOverlay',
  'sketchExportFormatFields',
  'sketchTrimTransparentPixels',
  'sketchExportLayerOptions',
  'sketchExportIncludedLayerIds',
  'exportGroupContentsOnly',
  'sketchOmitFrameFillInExport',
  'sketchLayerFlags',
  'sketchOverlay',
  'figOverlayFrameSettings',
  'sketchPrototypeViewport', 'sketchPrototypePaging',
  'prototypeDevicePreset',
  'prototypeExtendedKeys',
  'sketchPluginOrdinaryGroup',
] as const

/** Preserve layout, export format options (colorProfile, svgIncludeId,
 * svgOutlineText, etc.), layer flags, and source text layouts when detaching an
 * instance root or generated descendant (#7417). */
export function retainDetachedNodeBindings(
  d: DesignDocument,
  previous: DesignDocument,
  node: DesignNode,
  template: DesignNode | undefined,
): void {
  if (!template) return
  for (const key of DETACHED_NODE_BINDING_KEYS) {
    const value = readSketchNodeBinding(previous, node, key) ?? readSketchNodeBinding(previous, template, key)
    if (value !== undefined) setSketchNodeBinding(d, node, key, value)
  }
  const sourceLayouts = previous.designSystem?.sketchContainers?.textSourceLayouts as
    Record<string, unknown> | undefined
  if (sourceLayouts && Object.hasOwn(sourceLayouts, template.id)) {
    const system = (d.designSystem ??= emptySystem())
    const containers = (system.sketchContainers ??= {})
    const targetLayouts = (containers.textSourceLayouts ??= {}) as Record<string, unknown>
    if (!Object.hasOwn(targetLayouts, node.id)) {
      targetLayouts[node.id] = JSON.parse(JSON.stringify(sourceLayouts[template.id]))
    }
  }
}

/** Fail closed if the source instance or any affected main-component target
 * child (or its ancestor) is locked before pushing overrides (#7417). */
export function assertPushSourceUnlocked(d: DesignDocument, sourceIds: readonly string[]): void {
  const parents = allParents(d)
  for (const id of sourceIds) {
    if (isEffectivelyLocked(d, id, parents)) {
      throw localizedRuntimeError('图层已锁定')
    }
  }
}

export function assertPushTargetsUnlocked(d: DesignDocument, targetIds: Iterable<string>): void {
  const parents = allParents(d)
  for (const targetId of targetIds) {
    if (isEffectivelyLocked(d, targetId, parents)) {
      throw localizedRuntimeError('主组件已锁定，无法推送更改')
    }
  }
}
