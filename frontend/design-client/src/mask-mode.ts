import type { DesignDocument, DesignNode } from './model'

export function setMaskMode(document: DesignDocument, node: DesignNode, mode: NonNullable<DesignNode['maskType']>, sketch: boolean) {
  node.maskType = mode
  if (sketch && mode === 'alpha' && !node.maskChain) node.maskChain = 'start'
  if (document.schemaVersion < 4) document.schemaVersion = 4
}

export function isNamedMaskGroup(node: Pick<DesignNode, 'kind' | 'name'> | undefined): boolean {
  return node?.kind === 'group' && (node.name === '蒙版组' || node.name === 'Mask group')
}

export function maskGroupMaskChild(document: DesignDocument, node: DesignNode): DesignNode | undefined {
  if (!isNamedMaskGroup(node)) return undefined
  for (const id of node.children) {
    const child = document.nodes[id]
    if (child?.mask) return child
  }
  return undefined
}
