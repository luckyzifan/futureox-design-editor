import type { DesignDocument } from './model'
import type { DesignSystem } from './design-system'
import { allParents, type ParentMap } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { isNodeOnProtectedPage } from './protected-page-guard'

export function protectedPrototypeSource(doc: DesignDocument, id: string, parents: ParentMap = allParents(doc)) {
  return isEffectivelyLocked(doc, id, parents) || isNodeOnProtectedPage(doc, id, parents)
}

// Keep existing bindings playable. Only restrict new picker choices and defaults.
export function prototypeVariableChoices(system?: DesignSystem) {
  return Object.entries(system?.variables ?? {}).filter(([, variable]) => variable.scopes?.length !== 0)
}
