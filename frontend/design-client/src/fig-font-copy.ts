import { portableLabelFace } from './fig-label-boxes'
import { sourceFonts, unmatchedSourceFontRequests } from './font-matching'
import type { DesignDocument, DesignNode } from './model'

// Only suggest substitutions with a known source style and a corresponding
// editable Figma face. Keep exact-file requests and custom cuts untouched.
function portableFace(name: string) {
  const latin = /^DINPro[- ](Regular|Medium|Bold)$/.exec(name)
  if (latin) return 'Inter-' + latin[1]
  const han = /^Alibaba PuHuiTi[- ](Regular|Medium|Bold)$/.exec(name)
  if (han) return 'Noto Sans SC-' + han[1]
  if (name === 'YouSheBiaoTiHei') return 'Noto Sans SC-Black'
}

function* scope(doc: DesignDocument, pageId?: string): Generator<DesignNode> {
  if (!pageId) {
    yield* Object.values(doc.nodes)
    return
  }
  const stack = [...(doc.pages.find(page => page.id === pageId)?.children ?? [])]
  const visited = new Set<string>()
  while (stack.length) {
    const id = stack.pop()
    if (id === undefined) break
    if (visited.has(id)) continue
    visited.add(id)
    const node = doc.nodes[id]
    if (!node) continue
    yield node
    for (const child of node.children) stack.push(child)
  }
}

// Noto Sans SC has a one-em Han advance. Keep a single-line heading
// within its existing maximum width, without changing its fixed line box.
function fitHeading(n: DesignNode, source: ReturnType<typeof sourceFonts>) {
  const s = n.textStyle, run = n.textRuns?.[0], size = n.sizing
  if (!source.style?.startsWith('Noto Sans SC-') || !s?.wrap ||
      s.letterSpacing || s.paragraphIndent || s.writingMode === 'vertical' ||
      !s.lineHeightPixels || Math.ceil(s.lineHeightPixels) !== n.height ||
      size?.width !== 'hug' || size.height !== 'hug' || n.width !== size.maxWidth ||
      !/^[\u4e00-\u9fff]+$/u.test(n.text) || n.text.length * n.fontSize <= n.width) return
  if (run && (n.textRuns?.length !== 1 || run.start !== 0 || run.end !== n.text.length ||
      run.letterSpacing || run.lineHeight || run.paragraph?.indent ||
      (run.fontSize ?? n.fontSize) !== n.fontSize || (run.fontId ?? s.fontId) !== 'default' ||
      (source.runs?.[0] ?? source.style) !== source.style)) return
  const fontSize = Math.floor(100 * n.width / n.text.length) / 100
  if (fontSize < 1) return
  return { ...n, fontSize, ...(run && { textRuns: [{ ...run, fontSize }] }) }
}

/** Prepare only a shallow export snapshot. Never mutate nodes, bindings,
 * font resources or source records shared with the active editor. */
export function figFontCopy(doc: DesignDocument, pageId?: string) {
  const system = doc.designSystem
  if (!system) return
  const overrides: NonNullable<typeof system.fontSources> = {}
  const labels = new Map<string, string>()
  const pairs = new Set<string>()
  let count = 0, fitted = 0
  let nodes = doc.nodes
  for (const node of scope(doc, pageId)) {
    if (node.kind !== 'text' || node.instanceOrigin || node.textPath) continue
    const available = new Map<string, string>()
    for (const { name, digest } of unmatchedSourceFontRequests(doc, node)) {
      const next = !digest && portableFace(name)
      if (next) available.set(name, next)
    }
    if (!available.size) continue
    const source = sourceFonts(doc, node)
    const base = node.textStyle?.fontId ?? 'default'
    const next = { ...source }
    const runs = { ...source.runs }
    if (source.runs) next.runs = runs
    let changed = false
    const replace = (name: string) => {
      const target = available.get(name)
      if (!target) return name
      changed = true
      pairs.add(name + ' → ' + target.replace('-', ' '))
      return target
    }
    if (source.style && base === 'default' && !source.digest) next.style = replace(source.style)
    for (const [key, name] of Object.entries(source.runs ?? {})) {
      const run = node.textRuns?.[Number(key)]
      if (run && (run.fontId ?? base) === 'default' && !source.runDigests?.[key]) runs[key] = replace(name)
    }
    if (!changed) continue
    const label = portableLabelFace(node, next.style, next.runs?.[0])
    if (label && next.style !== source.style) labels.set(node.id, label)
    const heading = fitHeading(node, next)
    if (heading) {
      if (nodes === doc.nodes) nodes = { ...doc.nodes }
      nodes[node.id] = heading
      fitted++
    }
    Object.defineProperty(overrides, node.id, { value: next, enumerable: true })
    count++
  }
  if (!count) return
  return {
    count, fitted, labels, pairs: [...pairs],
    document: { ...doc, nodes, designSystem: { ...system, fontSources: { ...system.fontSources, ...overrides } } },
  }
}
