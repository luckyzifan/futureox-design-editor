// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import type { DesktopBridge } from '../desktop'
import {
  addDesignKnowledge,
  listDesignKnowledge,
  listDesignMemories,
  searchDesignKnowledge,
  searchDesignMemories,
} from './local-ai-store'
import { compactLlmMessages, type LlmMessage } from './agent-loop'
import { DesignMcpBridge, DesignToolGate } from './mcp-tool-bridge'

const MEMORY_KEY = 'futureox.design-memory.v1'
const KB_KEY = 'futureox.design-kb.v1'
const fallbackOnly = {} as DesktopBridge
const editors: Editor[] = []

function isWellFormedText(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
      index++
    } else if (code >= 0xdc00 && code <= 0xdfff) return false
  }
  return true
}

afterEach(() => {
  localStorage.clear()
  editors.splice(0).forEach(editor => editor.dispose())
})

function makeEditor() {
  const doc = blank('Unicode 6181')
  const title = node('text', 0, 0, 200, 40)
  title.name = 'Title'
  title.text = `${'a'.repeat(79)}🎨tail`
  doc.nodes[title.id] = title
  doc.pages[0].children = [title.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, titleId: title.id }
}

describe('issue #6181 Unicode-safe truncation and corrupt entry isolation', () => {
  test('compactLlmMessages bounds content without splitting emoji surrogate pairs', () => {
    const messages: LlmMessage[] = [
      { role: 'user', content: `${'u'.repeat(139)}🎨 user tail` },
      { role: 'assistant', content: `${'a'.repeat(179)}🎨 assistant tail` },
      { role: 'user', content: 'recent question' },
      { role: 'assistant', content: 'recent answer' },
      { role: 'user', content: 'latest' },
    ]
    const compacted = compactLlmMessages(messages, 2)
    expect(compacted).not.toBeNull()
    const summary = compacted!.info.summary
    expect(isWellFormedText(summary)).toBe(true)
    expect(summary).not.toContain('\ufffd')
    expect(summary).toContain(`- 用户需求：${'u'.repeat(139)}`)
    expect(summary).toContain(`- 助手结论：${'a'.repeat(179)}`)
  })

  test('chunkMarkdownClient splits long paragraphs on surrogate boundaries and keeps previews well-formed', async () => {
    const content = `${'a'.repeat(559)}🎨${'b'.repeat(400)}`
    const added = await addDesignKnowledge(
      { title: `${'t'.repeat(119)}🎨`, content },
      fallbackOnly,
    )
    expect(added.ok).toBe(true)
    if (!added.ok) return
    expect(isWellFormedText(added.doc.title)).toBe(true)
    expect(added.doc.title.length).toBeLessThanOrEqual(120)
    const stored = JSON.parse(localStorage.getItem(KB_KEY) || '[]') as Array<{
      chunks: Array<{ heading: string; text: string }>
    }>
    expect(stored[0].chunks.length).toBe(2)
    expect(stored[0].chunks.every(chunk => isWellFormedText(chunk.text))).toBe(true)
    expect(stored[0].chunks.map(chunk => chunk.text).join('')).toBe(content)

    localStorage.setItem(KB_KEY, JSON.stringify([{
      id: 'preview-doc',
      title: 'Preview',
      tags: [],
      content: `${'p'.repeat(179)}🎨tail`,
      chunks: [{ heading: 'Preview', text: 'needle' }],
      charCount: 185,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    }]))
    const listed = await listDesignKnowledge(fallbackOnly)
    expect(listed.docs[0]?.preview).toBe('p'.repeat(179))
    expect(isWellFormedText(listed.docs[0]?.preview ?? '')).toBe(true)
  })

  test('fallback knowledge and memory stores skip corrupt entries instead of throwing TypeError', async () => {
    localStorage.setItem(MEMORY_KEY, JSON.stringify({
      enabled: true,
      items: [
        {
          id: 'mem-good',
          content: 'brand spacing needle',
          category: 'brand',
          pinned: false,
          enabled: true,
          updatedAt: 2,
          createdAt: 1,
        },
        { id: 'mem-bad', content: 42, category: 'brand', enabled: true, updatedAt: 3 },
        null,
      ],
    }))
    const memories = await searchDesignMemories('needle', 8, fallbackOnly)
    expect(memories.map(item => item.id)).toEqual(['mem-good'])
    const listedMemories = await listDesignMemories(fallbackOnly)
    expect(listedMemories.items.map(item => item.id)).toEqual(['mem-good'])

    localStorage.setItem(KB_KEY, JSON.stringify([
      {
        id: 'kb-good',
        title: 'Good',
        tags: ['design'],
        content: 'needle content',
        chunks: [{ heading: 'Good', text: 'needle content' }],
        charCount: 14,
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
      { id: 'kb-bad', title: 42, content: 'needle', tags: [], chunks: [], enabled: true },
      { id: 'kb-bad-chunks', title: 'Bad', content: 'needle', tags: [], chunks: [{ heading: 'h', text: null }] },
      null,
    ]))
    const hits = await searchDesignKnowledge('needle', 5, fallbackOnly)
    expect(hits.map(hit => hit.docId)).toEqual(['kb-good'])
    const listedDocs = await listDesignKnowledge(fallbackOnly)
    expect(listedDocs.docs.map(doc => doc.id)).toEqual(['kb-good'])
  })

  test('MCP metadata text truncation and oversized tool outputs stay well-formed and valid JSON', async () => {
    const { editor, titleId } = makeEditor()
    const bridge = new DesignMcpBridge(editor, null)
    const gate = new DesignToolGate()

    const metadata = await bridge.executeTool('get_metadata', { nodeId: titleId }, gate)
    expect(metadata.ok).toBe(true)
    expect(isWellFormedText(metadata.output)).toBe(true)
    expect(metadata.output).not.toContain('\ufffd')

    const chunks = Array.from({ length: 100 }, (_, index) => ({
      heading: `Section ${index}`,
      text: `needle 🎨 ${'x'.repeat(540)}`,
    }))
    localStorage.setItem(KB_KEY, JSON.stringify([{
      id: 'kb-large',
      title: 'Large knowledge',
      tags: ['design'],
      content: chunks.map(chunk => chunk.text).join('\n'),
      chunks,
      charCount: 60_000,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    }]))
    const search = await bridge.executeTool('design_knowledge_search', { query: 'needle', limit: 100 }, gate)
    expect(search.ok).toBe(true)
    expect(search.output.length).toBeLessThanOrEqual(14_000)
    expect(isWellFormedText(search.output)).toBe(true)
    const parsedSearch = JSON.parse(search.output) as { ok: boolean; truncated?: boolean; hits?: unknown[] }
    expect(parsedSearch.ok).toBe(true)
    expect(parsedSearch.truncated).toBe(true)
    expect(Array.isArray(parsedSearch.hits)).toBe(true)

    const hugeResult = {
      items: Array.from({ length: 120 }, (_, index) => ({
        id: `item-${index}`,
        emoji: '🎨'.repeat(40),
        note: 'x'.repeat(80),
      })),
    }
    const desktop = {
      version: 1,
      renderPolicy: { cpuOnly: true },
      externalMcp: {
        list: async () => ({
          status: 'ok' as const,
          servers: [{
            name: 'srv',
            transport: 'http' as const,
            enabled: true,
            connected: true,
            status: 'connected',
            error: '',
            trustLevel: 'auto' as const,
            autoConnect: false,
            tools: [{
              name: 'read_huge',
              description: 'read huge',
              inputSchema: { type: 'object', properties: {} },
              danger: 'safe' as const,
            }],
          }],
        }),
        call: async () => ({ status: 'ok' as const, result: hugeResult }),
      },
    } as unknown as DesktopBridge
    const externalBridge = new DesignMcpBridge(editor, desktop)
    await externalBridge.refreshExternalAndSkills()
    const external = await externalBridge.executeTool('mcp__srv__read_huge', {}, gate)
    expect(external.ok).toBe(true)
    expect(external.tainted).toBe(true)
    expect(external.output.length).toBeLessThanOrEqual(14_000)
    expect(isWellFormedText(external.output)).toBe(true)
    const parsedExternal = JSON.parse(external.output) as { truncated?: boolean; items?: unknown[] }
    expect(parsedExternal.truncated).toBe(true)
    expect(Array.isArray(parsedExternal.items)).toBe(true)
  })
})
