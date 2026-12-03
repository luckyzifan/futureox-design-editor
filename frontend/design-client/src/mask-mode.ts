import type { DesignDocument, DesignNode } from './model'

export function setMaskMode(document: DesignDocument, node: DesignNode, mode: NonNullable<DesignNode['maskType']>, sketch: boolean) {
  node.maskType = mode
  if (sketch && mode === 'alpha' && !node.maskChain) node.maskChain = 'start'
  if (document.schemaVersion < 4) document.schemaVersion = 4
}
