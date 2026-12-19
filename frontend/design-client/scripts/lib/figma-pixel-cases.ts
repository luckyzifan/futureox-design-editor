export type PixelOrigin = { x: number; y: number }
type Origin = { x?: unknown; y?: unknown }
type McpCase = { kind: string; pngSha256: string; parameters: { width: number; height: number } & Origin }

const finiteOrigin = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0

export function mcpReferenceCases(source: { cases: McpCase[] }) {
  return source.cases.map(({ kind, pngSha256, parameters }) => ({
    id: kind,
    reference: kind + '.png',
    referenceSha256: pngSha256,
    options: { width: parameters.width, height: parameters.height },
    origin: { x: finiteOrigin(parameters.x), y: finiteOrigin(parameters.y) },
  }))
}

export function applyFixtureOrigin(document: { pages: { children: string[] }[]; nodes: Record<string, { transform: number[] }> },
  origin: PixelOrigin | undefined) {
  if (!origin || (origin.x === 0 && origin.y === 0)) return
  for (const page of document.pages) for (const id of page.children) {
    const root = document.nodes[id]
    if (!root) continue
    root.transform[4] += origin.x
    root.transform[5] += origin.y
  }
}

export function fixtureView(origin: PixelOrigin | undefined, zoom: number) {
  const x = -(origin?.x ?? 0) * zoom, y = -(origin?.y ?? 0) * zoom
  return { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y, zoom }
}
