// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import { emptySystem } from '../design-system'
import type { DesktopBridge } from '../desktop'
import { interfacePreference } from '../interface-preference'
import { installTestGlobals } from '../test-dom'
import { AgentSettings } from './AgentSettings'
import DesignAgentPanel from './DesignAgentPanel'
import { createMakeKit, extractMakeKitLibrary, makeKitSpecFromText } from './make-kits'
import { makeKitStorageKey, saveMakeKit } from './make-kits-store'

let root: Root | undefined
const editors: Editor[] = []

function makeEditor() {
  const doc = blank('Acme Brand')
  doc.schemaVersion = 42
  doc.designSystem = {
    ...emptySystem(),
    collections: { c1: { name: 'Brand', modes: ['Light', 'Dark'], defaultMode: 'Light' } },
    activeModes: { c1: 'Light' },
    variables: { v1: { name: 'color/primary', collection: 'c1', kind: 'color', values: { Light: '#C45425', Dark: '#FF8A5C' } } },
    styles: { s1: { name: 'Button/Primary', kind: 'paint', value: [] } },
  }
  const button = node('frame', 0, 0, 120, 44)
  button.name = 'Button'
  button.component = { variants: {}, properties: {} }
  button.fills = [{ ...button.fills[0], kind: 'solid', color: '#C45425', visible: true, opacity: 1 }]
  doc.nodes[button.id] = button
  doc.pages[0].children.push(button.id)
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, buttonId: button.id }
}

function setField(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flush(ms = 20) {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
}

async function mount(element: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(element) })
  await flush()
  return host
}

beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  Element.prototype.scrollTo = () => {}
  window.localStorage?.clear()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'coreDesktop')
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

function simplePdf(): File {
  const bytes = new TextEncoder().encode(`%PDF-1.7
1 0 obj
<< /Type /Page >>
endobj
2 0 obj
<< >>
stream
BT /F1 12 Tf (PDF requirement text) Tj ET
endstream
endobj
%%EOF`)
  return new File([bytes], 'brief.pdf', { type: 'application/pdf' })
}

test('Make Kits settings packages canvas library, Markdown spec, and local codebase with visual token editing', async () => {
  const { editor } = makeEditor()
  const writes: Array<{ handle: string; fileId: string; content: string }> = []
  const desktop = {
    version: 1,
    localCodebase: {
      open: async () => ({
        status: 'ok' as const,
        handle: 'handle-1',
        rootName: 'acme-ui',
        truncated: false,
        files: [
          { fileId: 'f1', path: 'package.json', content: JSON.stringify({ name: '@acme/ui', version: '1.2.0', dependencies: { react: '^19.0.0' } }) },
          { fileId: 'f2', path: 'src/Button.tsx', content: 'export interface ButtonProps { label: string }\nexport function Button({ label }: ButtonProps) { return <button>{label}</button> }' },
          { fileId: 'f3', path: 'src/theme.css', content: ':root { --color-primary: #C45425; --radius-card: 12px; }' },
        ],
      }),
      write: async (request: { handle: string; fileId: string; content: string }) => {
        writes.push(request)
        return { status: 'ok' as const, fileId: request.fileId, bytes: request.content.length }
      },
      close: async () => ({ status: 'ok' as const }),
    },
  } as unknown as DesktopBridge
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: desktop })

  const host = await mount(<AgentSettings editor={editor} initialSection="makeKits" />)
  const extract = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('从画布提取样式/变量/组件'))!
  await act(async () => extract.click())
  await flush()
  expect(host.textContent).toContain('1 色 · 1 变量 · 1 样式 · 1 组件')

  const specTitle = host.querySelector<HTMLInputElement>('input[aria-label="规范标题"]')!
  const specContent = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Markdown 规范内容"]')!
  await act(async () => {
    setField(specTitle, '品牌规范')
    setField(specContent, '# 品牌\n主色 #C45425，圆角 12px。')
  })
  const addSpec = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === '添加规范')!
  await act(async () => addSpec.click())
  await flush()
  expect(host.textContent).toContain('品牌规范')

  const openCode = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('选择本地代码目录'))!
  await act(async () => openCode.click())
  await flush(60)
  expect(host.querySelector('[data-testid="local-codebase-editor"]')).not.toBeNull()
  expect(host.querySelector('[data-testid="make-kit-codebase-summary"]')?.textContent).toContain('@acme/ui')
  expect(host.querySelector('[data-testid="local-codebase-source"]')?.textContent).toContain('Button')

  const tokenValue = host.querySelector<HTMLInputElement>('[data-testid="local-codebase-token-value"]')!
  await act(async () => { setField(tokenValue, '#112233') })
  await flush()
  const saveFiles = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === '保存修改回本地文件')!
  await act(async () => saveFiles.click())
  await flush(40)
  expect(writes.some(write => write.fileId === 'f3' && write.content.includes('--color-primary: #112233'))).toBe(true)

  const saveKit = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === '保存 Make Kit')!
  await act(async () => saveKit.click())
  await flush(80)
  expect(host.querySelectorAll('[data-testid="make-kit-row"]')).toHaveLength(1)
  const stored = JSON.parse(window.localStorage.getItem(makeKitStorageKey()) || '[]') as Array<Record<string, any>>
  expect(stored).toHaveLength(1)
  expect(stored[0].name).toContain('Kit')
  expect(stored[0].library.variables).toHaveLength(1)
  expect(stored[0].specs[0].content).toContain('主色 #C45425')
  expect(stored[0].codebase.packageName).toBe('@acme/ui')
  expect(stored[0].codebase.components[0].name).toBe('Button')
  expect(stored[0].codebase.tokens.find((token: { name: string }) => token.name === '--color-primary').value).toBe('#112233')
})

test('DesignAgentPanel attaches Make Kits plus text/audio attachments and injects bounded context on send', async () => {
  const { editor } = makeEditor()
  const kit = createMakeKit({
    name: 'Acme Kit',
    description: 'Design context',
    library: extractMakeKitLibrary(editor),
    specs: [makeKitSpecFromText('Button Spec', 'Primary button radius 12px.', ['tokens'])],
  })
  const saved = await saveMakeKit(kit, null)
  expect(saved.ok).toBe(true)

  const calls: Array<Record<string, unknown>> = []
  const desktop = {
    version: 1,
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          providers: [{ id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false }],
        }
      },
      async turn(body: Record<string, unknown>) {
        calls.push(body)
        return {
          status: 'ok' as const,
          turn: {
            sessionId: body.session_id, skills: [], assistant: 'local-rules', summary: 'ok', mutationId: 'm1',
            targetPageId: editor.state.page, operations: [],
            items: [{ type: 'UserMessage', id: 'u1', text: body.message }, { type: 'AgentMessage', id: 'a1', text: 'ok', phase: 'Final' }],
          },
        }
      },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
    },
    designAttachments: {
      async status() { return { status: 'ok' as const, transcriptionAvailable: true, engine: 'whisper-cpp' } },
      async transcribeAudio() { return { status: 'ok' as const, text: 'hello spoken design notes' } },
    },
  } as unknown as DesktopBridge
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: desktop })

  const host = await mount(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  const kitButton = host.querySelector<HTMLButtonElement>('[data-make-kit]')!
  expect(kitButton).not.toBeNull()
  expect(kitButton.getAttribute('aria-pressed')).toBe('false')
  await act(async () => kitButton.click())
  expect(kitButton.getAttribute('aria-pressed')).toBe('true')

  const input = host.querySelector<HTMLInputElement>('input[type="file"][accept*=".pdf"]')!
  const textFile = new File(['# Local notes\nKeep spacing 8px.'], 'notes.md', { type: 'text/markdown' })
  const audioFile = new File([new Uint8Array([1, 2, 3, 4])], 'voice.mp3', { type: 'audio/mpeg' })
  const pdfFile = simplePdf()
  await act(async () => {
    Object.defineProperty(input, 'files', { configurable: true, value: [textFile, audioFile, pdfFile] })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 80))
  })
  expect(host.querySelector('.nomi-attach-item[data-attachment-kind="text"]')).not.toBeNull()
  expect(host.querySelector('.nomi-attach-item[data-attachment-kind="audio"]')).not.toBeNull()
  expect(host.querySelector('.nomi-attach-item[data-attachment-kind="pdf"]')).not.toBeNull()
  expect(host.querySelector('[data-testid="prompt-attachment-row"]')?.textContent).toContain('notes.md')
  expect(host.querySelector('[data-testid="prompt-attachment-row"]')?.textContent).toContain('转写')

  const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!
  await act(async () => setField(textarea, '请按套件规范更新按钮'))
  const send = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === '发送')!
  await act(async () => send.click())
  await flush(60)
  expect(calls).toHaveLength(1)
  const message = String(calls[0].message)
  expect(message).toContain('<make_kits>')
  expect(message).toContain('Button Spec')
  expect(message).toContain('<prompt_attachments>')
  expect(message).toContain('Keep spacing 8px.')
  expect(message).toContain('PDF requirement text')
  expect(message).toContain('hello spoken design notes')
  expect(message).toContain('请按套件规范更新按钮')
  expect(host.querySelector('.nomi-attach-history-chip[data-attachment-kind="text"]')?.textContent).toContain('notes.md')
  expect(host.querySelector('[data-kit-history="Acme Kit"]')).not.toBeNull()
})

test('Make Kits settings and visual editor stay fully English in en locale', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const { editor } = makeEditor()
  const desktop = {
    version: 1,
    localCodebase: {
      open: async () => ({
        status: 'ok' as const, handle: 'h-en', rootName: 'acme-ui', truncated: false,
        files: [
          { fileId: 'f1', path: 'package.json', content: JSON.stringify({ name: '@acme/ui', version: '1.0.0' }) },
          { fileId: 'f2', path: 'src/Button.tsx', content: 'export function Button() { return <button /> }' },
          { fileId: 'f3', path: 'src/theme.css', content: ':root { --color-primary: #C45425; }' },
        ],
      }),
      write: async () => ({ status: 'ok' as const, fileId: 'f3', bytes: 1 }),
      close: async () => ({ status: 'ok' as const }),
    },
  } as unknown as DesktopBridge
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: desktop })
  const host = await mount(<AgentSettings editor={editor} initialSection="makeKits" />)
  expect(host.textContent).toContain('Make Kits local design context')
  const openCode = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Choose local code folder'))!
  await act(async () => openCode.click())
  await flush(60)
  expect(host.querySelector('[data-testid="local-codebase-editor"]')).not.toBeNull()
  expect(host.textContent).toContain('Local codebase visual editor')
  expect(host.textContent || '').not.toMatch(/[\u4e00-\u9fff]/)
})
