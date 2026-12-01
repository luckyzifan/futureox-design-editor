import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Editor } from '../src/engine'
import { userPages } from '../src/fig-document'
import { setFigmaDevMode } from '../src/figma-dev-mode'
import { importFig } from '../src/import-fig'
import { interfacePreference } from '../src/interface-preference'
import { initializePicking } from '../src/kernel/picking'
import { Layers } from '../src/Layers'
import { blank } from '../src/model'

export async function measureLayers() {
  await initializePicking()
  const bytes = new Uint8Array(await (await fetch('/handoff.fig')).arrayBuffer())
  const doc = importFig(bytes, 'Handoff').document
  const pages = userPages(doc)
  // Take frames from each page, preserving the authored hierarchy as the ordering oracle.
  const frames = pages.map(page => {
    const result: string[] = []
    const visit = (id: string) => {
      const node = doc.nodes[id]
      if ((node.kind === 'frame' || node.kind === 'section') && !node.instanceOrigin) result.push(id)
      node.children.forEach(visit)
    }
    page.children.forEach(visit)
    return result
  })
  const marked = new Set<string>()
  for (let i = 0; marked.size < 24 && frames.some(ids => i < ids.length); i++)
    for (const ids of frames) if (ids[i] && marked.size < 24) marked.add(ids[i])
  if (marked.size !== 24) throw Error('Fixture requires 24 handoff frames')
  doc.schemaVersion = Math.max(doc.schemaVersion, 37)
  Array.from(marked).forEach((id, i) => { doc.nodes[id].devStatus = i % 2 ? 'completed' : 'ready' })
  const editor = new Editor(blank())
  if (!editor.load(doc)) throw Error('Could not open the handoff document')
  const current = pages.find(page => page.children.filter(id => doc.nodes[id].visible).length >= 2)
  if (!current) throw Error('Fixture requires a page with two visible roots')
  if (current.id !== editor.state.page && !editor.switchPage(current.id)) throw Error('Page switch failed')
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const expected = frames.flatMap((ids, i) => ids.filter(id => marked.has(id)).map(id => {
    const node = doc.nodes[id], suffix = pages[i].id === current.id ? '' : ` · ${pages[i].name}`
    return [node.name + suffix, node.devStatus === 'ready' ? 'Ready for dev' : 'Completed']
  }))
  const root = createRoot(document.getElementById('root')!)
  const modes = []
  try {
    for (const devMode of [false, true]) {
      flushSync(() => { setFigmaDevMode(devMode); root.render(<Layers editor={editor} showPages={false} />) })
      const actual = Array.from(document.querySelectorAll('[data-testid="ready-for-development"] li button'),
        row => Array.from(row.children, span => span.textContent))
      if (JSON.stringify(actual) !== JSON.stringify(devMode ? expected : [])) throw Error('Handoff labels or order changed')
      const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-layer-id]'))
        .filter(row => doc.nodes[row.dataset.layerId!].visible).slice(0, 2)
      if (rows.length !== 2) throw Error('Missing visible rows')
      const samplesMs = []
      for (let batch = 0; batch < 12; batch++) {
        let elapsed = 0
        for (let i = 0; i < 12; i++) {
          const target = rows[i % 2]
          const event = new PointerEvent('pointerover', { bubbles: true })
          const start = performance.now()
          flushSync(() => target.dispatchEvent(event))
          elapsed += performance.now() - start
          if (target.dataset.hovered !== 'true' || rows[(i + 1) % 2].dataset.hovered !== 'false' ||
              editor.state.hover !== target.dataset.layerId) throw Error('Pointer hover was not committed')
        }
        if (batch >= 3) samplesMs.push(elapsed / 12)
      }
      modes.push({ devMode, samplesMs })
    }
    return { nodes: Object.keys(editor.state.doc.nodes).length, pages: pages.length, marked: marked.size, rows: expected, modes }
  } finally { flushSync(() => root.unmount()); editor.dispose() }
}
