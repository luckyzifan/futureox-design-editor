// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank } from '../model'
import type { DesktopBridge } from '../desktop'
import { DesignMcpBridge } from './mcp-tool-bridge'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
})

function makeEditor() {
  const editor = new Editor(blank('MCP Catalog Cache'))
  editors.push(editor)
  return editor
}

function externalServer(toolNames: string[]) {
  return {
    name: 'srv',
    transport: 'http' as const,
    enabled: true,
    connected: true,
    status: 'connected',
    error: '',
    trustLevel: 'read-auto' as const,
    autoConnect: false,
    tools: toolNames.map(name => ({
      name,
      description: name,
      inputSchema: { type: 'object', properties: {} },
      danger: 'safe' as const,
    })),
  }
}

test('cached tool catalog resolves O(1) names and invalidates when external MCP tools change', async () => {
  const editor = makeEditor()
  let servers = [externalServer(['read_a', 'read_b'])]
  const desktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    externalMcp: { list: async () => ({ status: 'ok' as const, servers }) },
    designSkills: { list: async () => ({ status: 'ok' as const, skills: [] }) },
  } as unknown as DesktopBridge
  const bridge = new DesignMcpBridge(editor, desktop)

  expect(bridge.findTool('design_node_get')?.name).toBe('design_node_get')
  const facadeCount = bridge.getDesignApiCount()

  await bridge.refreshExternalAndSkills()
  expect(bridge.findTool('mcp__srv__read_a')?.source).toBe('external-mcp')
  expect(bridge.findTool('mcp__srv__read_b')?.source).toBe('external-mcp')
  expect(bridge.allTools().filter(tool => tool.source === 'external-mcp')).toHaveLength(2)
  expect(bridge.allTools().length).toBeGreaterThan(facadeCount)

  servers = [externalServer(['read_c'])]
  await bridge.refreshExternalAndSkills()
  expect(bridge.findTool('mcp__srv__read_a')).toBeUndefined()
  expect(bridge.findTool('mcp__srv__read_c')?.source).toBe('external-mcp')
  expect(bridge.findTool('design_node_get')?.name).toBe('design_node_get')
})


test('duplicate external tool names resolve to the first catalog entry', async () => {
  const editor = makeEditor()
  const servers = [{
    ...externalServer(['dup']),
    tools: [
      { name: 'dup', description: 'first', inputSchema: { type: 'object', properties: {} }, danger: 'safe' as const },
      { name: 'dup', description: 'second', inputSchema: { type: 'object', properties: {} }, danger: 'safe' as const },
    ],
  }]
  const desktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    externalMcp: { list: async () => ({ status: 'ok' as const, servers }) },
    designSkills: { list: async () => ({ status: 'ok' as const, skills: [] }) },
  } as unknown as DesktopBridge
  const bridge = new DesignMcpBridge(editor, desktop)
  await bridge.refreshExternalAndSkills()
  expect(bridge.findTool('mcp__srv__dup')?.description).toBe('[External MCP: srv] first')
})
