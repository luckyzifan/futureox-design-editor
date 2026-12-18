// @vitest-environment jsdom
// Issue #4041 (zh-CN interface, Figma layout): after 「导出 Sketch 并比较往返」
// the design assistant listed the raw English kernel refusal plus the
// automation JSON details when the real Sketch encoder rejected the document,
// while the File menu explained the same refusal in Chinese.
//
// Contract pinned here: the gap entry carries the localized explanation the
// Sketch export dialog uses for the active interface locale, still says that
// the real encoder refused the round trip, and never shows the raw kernel
// message or the JSON details. Text mapping plus a jsdom panel mount only --
// no Electron window, Linux GUI or real-GPU result is claimed here.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, node, type DesignDocument } from '../model'
import type { DesktopBridge } from '../desktop'
import { interfacePreference } from '../interface-preference'
import { AutomationError } from '../automation/types'
import { exportSketchDocument } from '../automation/sketch'
import { sketchExportFailureNotice, sketchExportFailureText } from '../sketch-export-failure-text'
import DesignAgentPanel from './DesignAgentPanel'
import { sketchRoundTripGaps } from './format-gap'

// Pass through to the real encoder; one test replaces it to inject a refusal
// the export dialog has no catalogued wording for.
vi.mock('../automation/sketch', async importOriginal => {
  const actual = await importOriginal<typeof import('../automation/sketch')>()
  return { ...actual, exportSketchDocument: vi.fn(actual.exportSketchDocument) }
})

const RAW = /The shared Sketch codec|\{"reason"|unsupported lossless conversion|Sketch export cannot represent/

/** A layer whose placement is scaled: the real Sketch encoder refuses it. */
function scaledDocument(): DesignDocument {
  const doc = blank('4041')
  const rect = node('rectangle')
  rect.transform = [0.75, 0, 0, 0.75, 0, 0]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return doc
}

/** The raw kernel refusal the Sketch export dialog receives for this document. */
function kernelRefusal(doc: DesignDocument): Error {
  try { exportSketchDocument(doc) }
  catch (error) { return new Error((error as { details: { reason: string } }).details.reason) }
  throw new Error('expected the real Sketch encoder to refuse this document')
}

test('#4041 zh-CN lists the export dialog wording for a refused round trip, not the kernel text or JSON', () => {
  const editor = new Editor(scaledDocument())
  try {
    const dialog = sketchExportFailureText(kernelRefusal(editor.state.doc), 'zh-CN')!
    expect(dialog).toMatch(/^无法导出 Sketch：图层 .* 的放置带有缩放或斜切/)
    const report = sketchRoundTripGaps(editor.state.doc, 'zh-CN')
    expect(report.gaps).toEqual([{ code: 'missing-frame', detail: `Sketch 往返被真实编码器拒绝：${dialog}` }])
    expect(report.gaps[0].detail).not.toMatch(RAW)
  } finally { editor.dispose() }
})

test('#4041 en, and a caller without a locale, keep an English entry with the export dialog wording', () => {
  const editor = new Editor(scaledDocument())
  try {
    const dialog = sketchExportFailureText(kernelRefusal(editor.state.doc), 'en')!
    expect(dialog).toMatch(/^Cannot export Sketch: layer .* uses a scaled or sheared placement/)
    const expected = [{ code: 'missing-frame', detail: `Sketch round trip was rejected by the real encoder: ${dialog}` }]
    expect(sketchRoundTripGaps(editor.state.doc, 'en').gaps).toEqual(expected)
    expect(sketchRoundTripGaps(editor.state.doc).gaps).toEqual(expected)
    expect(expected[0].detail).not.toMatch(RAW)
  } finally { editor.dispose() }
})

test('#4041 a refusal without catalogued wording still drops the JSON wrapper and the raw message', () => {
  const reason = 'unsupported lossless conversion: Sketch cannot preserve non-destructive repeated transforms on layer `Frame A`'
  vi.mocked(exportSketchDocument).mockImplementationOnce(() => {
    throw new AutomationError('unsupported_fidelity', 'The shared Sketch codec could not export this document', { reason })
  })
  const dialog = sketchExportFailureNotice(new Error(reason), 'zh-CN')
  expect(sketchExportFailureText(new Error(reason), 'zh-CN')).toBeUndefined()
  const detail = sketchRoundTripGaps(scaledDocument(), 'zh-CN').gaps[0].detail
  expect(detail).toBe(`Sketch 往返被真实编码器拒绝：${dialog}`)
  expect(detail).toContain('non-destructive repeated transforms on layer `Frame A`')
  expect(detail).not.toMatch(RAW)
})

test('#4041 a wrapper failure without a kernel reason keeps its message inside the localized frame', () => {
  vi.mocked(exportSketchDocument).mockImplementationOnce(() => {
    throw new AutomationError('kernel_not_ready', 'The shared Sketch codec is not initialized; wait for the editor to finish loading')
  })
  expect(sketchRoundTripGaps(scaledDocument(), 'zh-CN').gaps).toEqual([{
    code: 'missing-frame',
    detail: 'Sketch 往返被真实编码器拒绝：无法导出 Sketch：The shared Sketch codec is not initialized; wait for the editor to finish loading',
  }])
})

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

function stubHost(): DesktopBridge {
  return {
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          providers: [{ id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false }],
        }
      },
      async turn() { return { status: 'ok' as const, turn: {} } },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.localStorage.clear()
  Element.prototype.scrollTo = () => {}
  editor = new Editor(scaledDocument())
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ''
  interfacePreference.set({ locale: 'zh-CN' })
  editor?.dispose()
  editor = undefined
  vi.unstubAllGlobals()
})

async function runRoundTrip() {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<DesignAgentPanel editor={editor!} desktop={stubHost()} onClose={() => {}} />) })
  const button = document.querySelector<HTMLButtonElement>('.design-agent-compare .design-ai-actions button:last-child')!
  expect(button.disabled).toBe(false)
  await act(async () => { button.click() })
  const compare = document.querySelector('.design-agent-compare')!
  return {
    status: compare.querySelector('[role="status"]')!.textContent,
    gaps: [...compare.querySelectorAll('li')].map(item => item.textContent),
  }
}

test('#4041 zh-CN assistant shows the Chinese refusal under 「导出 Sketch 并比较往返」', async () => {
  const { status, gaps } = await runRoundTrip()
  expect(status).toBe('当前文档 Sketch 往返 · 1 处差距')
  expect(gaps).toHaveLength(1)
  expect(gaps[0]).toMatch(/^Sketch 往返被真实编码器拒绝：无法导出 Sketch：图层 .* 的放置带有缩放或斜切，Sketch 只能保存刚性放置。请使用原生 \.fd 文档；也可以选择「烘焙为矢量并继续导出」。$/)
  expect(gaps[0]).not.toMatch(RAW)
})

test('#4041 en assistant shows the English refusal under "Export Sketch and compare the round trip"', async () => {
  interfacePreference.set({ locale: 'en' })
  const { status, gaps } = await runRoundTrip()
  expect(document.querySelector<HTMLButtonElement>('.design-agent-compare .design-ai-actions button:last-child')!.textContent).toBe('Export Sketch and compare the round trip')
  expect(status).not.toMatch(/当前文档|处差距/)
  expect(gaps).toHaveLength(1)
  expect(gaps[0]).toMatch(/^Sketch round trip was rejected by the real encoder: Cannot export Sketch: layer .* uses a scaled or sheared placement and Sketch only keeps rigid placement\./)
  expect(gaps[0]).not.toMatch(RAW)
})
